import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import formbody from '@fastify/formbody';
import websocket from '@fastify/websocket';
import {
  createRequestContext,
  PanelDispatcher,
  ProtocolException,
  ReadinessChecker,
  WsDispatcher,
  type ClockPort,
  type LockPort,
  type PanelDefinition,
  type PersistencePort,
  type Principal,
  type RequestContext,
  type StateStorePort,
  type StoragePort,
  type TenantContext,
} from '@ftpsofts/panel-suite-backend-node-core';
import { HtmlPanelRendererNode } from '@ftpsofts/panel-suite-render-html-node';

export class LocalStorageAdapterNode implements StoragePort {
  constructor(
    private readonly quarantineRoot: string,
    private readonly durableRoot: string,
  ) {}

  private safePath(root: string, objectKey: string): string {
    if (objectKey.includes('..') || objectKey.includes('\0')) {
      throw new ProtocolException('INVALID_PAYLOAD', 'Unsafe object key.');
    }
    return path.join(root, objectKey.replace(/^\/+/, ''));
  }

  public async putQuarantine(objectKey: string, bytes: Uint8Array): Promise<void> {
    const p = this.safePath(this.quarantineRoot, objectKey);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, bytes);
  }

  public async existsQuarantine(objectKey: string): Promise<boolean> {
    try {
      await fs.access(this.safePath(this.quarantineRoot, objectKey));
      return true;
    } catch {
      return false;
    }
  }

  public async promoteToDurable(quarantineKey: string, durableKey: string): Promise<void> {
    const src = this.safePath(this.quarantineRoot, quarantineKey);
    const dst = this.safePath(this.durableRoot, durableKey);
    await fs.mkdir(path.dirname(dst), { recursive: true });
    await fs.copyFile(src, dst);
    await fs.unlink(src).catch(() => {});
  }

  public async existsDurable(durableKey: string): Promise<boolean> {
    try {
      await fs.access(this.safePath(this.durableRoot, durableKey));
      return true;
    } catch {
      return false;
    }
  }

  public async deleteQuarantine(objectKey: string): Promise<void> {
    await fs.unlink(this.safePath(this.quarantineRoot, objectKey)).catch(() => {});
  }
}

export interface ContextResolver {
  resolvePrincipal(userId: string, tenantId: string | null): Promise<Principal | null>;
  resolveTenant(slugOrId: string): Promise<TenantContext | null>;
}

export interface FastifyPanelSuiteOptions {
  panel: PanelDefinition;
  dispatcher: PanelDispatcher;
  persistence: PersistencePort;
  stateStore: StateStorePort;
  lock?: LockPort | null;
  contextResolver: ContextResolver;
  basePath?: string;
  runtimeId?: string;
  csrfSecret?: string;
  clock?: ClockPort;
  uiHtmlDistDir?: string;
  reactDistDir?: string;
  mode?: 'react' | 'html';
}

export async function registerPanelSuiteFastify(app: FastifyInstance, opts: FastifyPanelSuiteOptions): Promise<void> {
  const basePath = (opts.basePath ?? '').replace(/\/$/, '');
  const runtimeId = opts.runtimeId ?? 'node-fastify';
  const csrfSecret = opts.csrfSecret ?? 'm4-fastify-csrf-token';
  const renderer = new HtmlPanelRendererNode();
  const readiness = new ReadinessChecker(opts.persistence, opts.stateStore, opts.lock ?? null);
  const wsDispatcher = new WsDispatcher(opts.panel, opts.dispatcher);

  await app.register(formbody);
  await app.register(websocket);

  const buildCtx = async (req: FastifyRequest, panelId: string, overrides?: { user?: string; tenant?: string; locale?: string }): Promise<RequestContext> => {
    const query = (req.query ?? {}) as Record<string, string | undefined>;
    const userId = overrides?.user ?? String(req.headers['x-panel-user'] ?? query.user ?? '');
    const tenantSlugOrId = overrides?.tenant ?? String(req.headers['x-panel-tenant'] ?? query.tenant ?? '');
    const locale = overrides?.locale ?? String(req.headers['x-panel-locale'] ?? query.locale ?? 'en-US');
    const timezone = String(req.headers['x-panel-timezone'] ?? query.timezone ?? 'America/New_York');
    const origin = String(req.headers.origin ?? 'http://localhost');
    const sessionId = typeof req.headers['x-panel-session'] === 'string' ? req.headers['x-panel-session'] : 'fastify-sess';

    const tenant = tenantSlugOrId ? await opts.contextResolver.resolveTenant(tenantSlugOrId) : null;
    const principal = userId ? await opts.contextResolver.resolvePrincipal(userId, tenant?.id ?? null) : null;

    return createRequestContext({
      correlationId: String(req.headers['x-correlation-id'] ?? `fast-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
      panelId,
      principal,
      sessionId,
      tenant,
      locale,
      timezone,
      currency: tenant?.currency ?? 'USD',
      trustedOrigin: origin,
      clock: opts.clock,
    });
  };

  const sendError = (reply: FastifyReply, err: ProtocolException, requestId: string, instanceId = 'unknown') => {
    return reply.status(err.httpStatus).send({
      protocol_version: PanelDispatcher.PROTOCOL_VERSION,
      request_id: requestId,
      instance_id: instanceId,
      revision: 0,
      schema_definition_version: opts.panel.schemaDefinitionVersion ?? '1.0.0',
      sync_mode: 'noop',
      validation_errors: {},
      server_mutations: [],
      effects: [],
      error: {
        code: err.errorCode,
        message: err.message,
        retryable: err.retryable,
      },
    });
  };

  app.get(`${basePath}/health/live`, async () => ({
    status: 'ok',
    runtime: runtimeId,
    base_path: basePath,
  }));

  app.get(`${basePath}/health/ready`, async (_req, reply) => {
    const res = await readiness.check();
    return reply.status(res.http_status).send(res);
  });

  app.get(`${basePath}/panels/:panelId/capabilities`, async () => {
    return opts.dispatcher.capabilitiesManifest(runtimeId, process.version);
  });

  app.get(`${basePath}/panels/:panelId/bootstrap`, async (req, reply) => {
    const params = req.params as { panelId: string };
    const query = (req.query ?? {}) as Record<string, string | undefined>;
    const reqId = String(req.headers['x-correlation-id'] ?? 'req-boot');
    try {
      const ctx = await buildCtx(req, params.panelId);
      const routeId = query.route ?? 'customers.list';
      const recordId = query.record_id || null;
      const reqCaps = query.required_capabilities ? query.required_capabilities.split(',') : [];
      return await opts.dispatcher.bootstrap(ctx, routeId, recordId, reqCaps);
    } catch (e) {
      if (e instanceof ProtocolException) return sendError(reply, e, reqId);
      return sendError(reply, new ProtocolException('INTERNAL_ERROR', 'Unexpected server error.'), reqId);
    }
  });

  app.post(`${basePath}/panels/:panelId/intents`, async (req, reply) => {
    const params = req.params as { panelId: string };
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendError(reply, new ProtocolException('INVALID_PAYLOAD', 'Malformed JSON request body.'), 'req-invalid');
    }
    const wantsFragment = req.headers['x-panel-html-fragment'] === '1';
    if (wantsFragment && req.headers['x-csrf-token'] !== csrfSecret) {
      return reply.status(403).type('text/html').send('<div class="ps-alert ps-alert-error" role="alert">Invalid CSRF token.</div>');
    }
    const requestId = String(body.request_id ?? 'req-unknown');
    const instanceId = String(body.instance_id ?? 'unknown');
    try {
      const ctx = await buildCtx(req, params.panelId);
      const res = await opts.dispatcher.dispatch(ctx, body);
      if (!wantsFragment) return res;

      const resync = await opts.dispatcher.dispatch(ctx, {
        protocol_version: '1.0.0',
        request_id: `frag-${Date.now()}`,
        panel_id: params.panelId,
        instance_id: String(res.instance_id),
        schema_definition_version: String(res.schema_definition_version ?? '1.0.0'),
        base_revision: res.revision,
        operation: 'resync',
        target_id: 'panel/resync',
        payload: {},
      });
      resync.validation_errors = res.validation_errors ?? {};
      resync.effects = res.effects ?? [];
      const html = renderer.renderPanelFragment(resync, {
        basePath,
        csrfToken: csrfSecret,
        user: ctx.principal?.id ?? '',
        tenant: ctx.tenant?.slug ?? '',
        locale: ctx.locale,
      });
      return reply.type('text/html; charset=utf-8').send(html);
    } catch (e) {
      if (e instanceof ProtocolException) {
        if (wantsFragment) {
          return reply
            .status(e.httpStatus)
            .type('text/html; charset=utf-8')
            .send(`<div id="ps-html-root" class="ps-shell"><main class="ps-main"><div class="ps-alert ps-alert-error" role="alert" data-testid="error-banner"><strong>${HtmlPanelRendererNode.escapeHtml(e.errorCode)}:</strong> ${HtmlPanelRendererNode.escapeHtml(e.message)}</div></main></div>`);
        }
        return sendError(reply, e, requestId, instanceId);
      }
      return sendError(reply, new ProtocolException('INTERNAL_ERROR', 'Unexpected server error.'), requestId, instanceId);
    }
  });

  app.get(`${basePath}/ws`, { websocket: true }, (socket, req) => {
    const connId = `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let ctxReady: RequestContext | null = null;
    let closed = false;
    const pendingRaw: string[] = [];

    const handleRawMessage = async (text: string) => {
      if (!ctxReady) return;
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        const out = await wsDispatcher.handleMessage(connId, ctxReady, parsed);
        socket.send(JSON.stringify(out));
      } catch (e) {
        if (e instanceof ProtocolException) {
          socket.send(JSON.stringify({ error: { code: e.errorCode, message: e.message, retryable: e.retryable } }));
        } else {
          socket.send(JSON.stringify({ error: { code: 'INVALID_PAYLOAD', message: 'Malformed WS message' } }));
        }
      }
    };

    socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : Array.isArray(raw) ? Buffer.concat(raw).toString('utf8') : Buffer.from(raw).toString('utf8');
      if (!ctxReady) {
        pendingRaw.push(text);
        return;
      }
      void handleRawMessage(text);
    });

    socket.on('close', () => {
      closed = true;
      wsDispatcher.disconnect(connId);
    });

    void (async () => {
      const ctx = await buildCtx(req, opts.panel.id);
      if (closed) return;
      try {
        await wsDispatcher.authenticateConnection(connId, ctx);
      } catch (e) {
        const msg = e instanceof ProtocolException ? { error: { code: e.errorCode, message: e.message } } : { error: { code: 'FORBIDDEN', message: 'Forbidden' } };
        socket.send(JSON.stringify(msg));
        socket.close(1008, 'Unauthorized');
        return;
      }
      ctxReady = ctx;
      for (const queued of pendingRaw.splice(0, pendingRaw.length)) {
        await handleRawMessage(queued);
      }
    })();
  });

  // Static assets for ui-html or built React app
  if (opts.uiHtmlDistDir) {
    const htmlDist = opts.uiHtmlDistDir;
    app.get(`${basePath}/assets/panel-suite-html.min.js`, async (_req, reply) => {
      const content = await fs.readFile(path.join(htmlDist, 'panel-suite-html.min.js'));
      return reply.type('application/javascript; charset=utf-8').send(content);
    });
    app.get(`${basePath}/assets/panel-suite-html.css`, async (_req, reply) => {
      const content = await fs.readFile(path.join(htmlDist, 'panel-suite-html.css'));
      return reply.type('text/css; charset=utf-8').send(content);
    });
  }

  if (opts.reactDistDir) {
    const reactDist = opts.reactDistDir;
    app.get(`${basePath}/assets/:file`, async (req, reply) => {
      const file = (req.params as { file: string }).file;
      if (file.includes('..') || file.includes('/')) return reply.status(404).send('Not found');
      const full = path.join(reactDist, 'assets', file);
      const data = await fs.readFile(full).catch(() => null);
      if (!data) return reply.status(404).send('Not found');
      const mime = file.endsWith('.js') ? 'application/javascript; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/octet-stream';
      return reply.type(mime).send(data);
    });
  }

  if (opts.mode === 'react' && opts.reactDistDir) {
    const reactIndexPath = path.join(opts.reactDistDir, 'index.html');
    app.get(`${basePath}/`, async (_req, reply) => {
      const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
      const html = await fs.readFile(reactIndexPath, 'utf8');
      const patched = html
        .replace(/__PS_CSP_NONCE__/g, nonce)
        .replace(/__PS_BASE_PATH__/g, basePath)
        .replace(/\.\/assets\//g, `${basePath}/assets/`)
        .replace(/src="\/assets\//g, `src="${basePath}/assets/`)
        .replace(/href="\/assets\//g, `href="${basePath}/assets/`)
        .replace(/<script type="module"/g, `<script type="module" nonce="${nonce}"`);
      reply.header(
        'Content-Security-Policy',
        `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
      );
      reply.header('X-Content-Type-Options', 'nosniff');
      return reply.type('text/html; charset=utf-8').send(patched);
    });
  } else if (opts.mode === 'html') {
    app.get(`${basePath}/`, async (req, reply) => {
      const query = (req.query ?? {}) as Record<string, string | undefined>;
      const user = query.user ?? 'u-admin';
      const tenant = query.tenant ?? 'acme-north';
      const locale = query.locale ?? 'en-US';
      const route = query.route ?? 'customers.list';
      const recordId = query.record_id || null;
      const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
      reply.header(
        'Content-Security-Policy',
        `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
      );
      reply.header('X-Content-Type-Options', 'nosniff');
      const ctx = await buildCtx(req, opts.panel.id, { user, tenant, locale });
      try {
        const boot = await opts.dispatcher.bootstrap(ctx, route, recordId);
        const doc = renderer.renderDocument(boot, { basePath, csrfToken: csrfSecret, cspNonce: nonce, user, tenant, locale });
        return reply.type('text/html; charset=utf-8').send(doc);
      } catch (e) {
        if (e instanceof ProtocolException) {
          const doc = renderer.renderDocument({
            protocol_version: '1.0.0',
            request_id: ctx.correlationId,
            instance_id: 'err-inst',
            revision: 0,
            schema_definition_version: '1.0.0',
            sync_mode: 'noop',
            snapshot: { panel: { id: opts.panel.id, brand_name: opts.panel.brandName, actor: { id: user }, tenant: { slug: tenant }, locale }, navigation: [], resource: null },
            validation_errors: {},
            server_mutations: [],
            effects: [],
            error: { code: e.errorCode, message: e.message, retryable: e.retryable },
          }, { basePath, csrfToken: csrfSecret, cspNonce: nonce, user, tenant, locale });
          return reply.status(e.httpStatus).type('text/html; charset=utf-8').send(doc);
        }
        throw e;
      }
    });

    app.post(`${basePath}/html/submit`, async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body._csrf !== csrfSecret) return reply.status(403).send('Invalid CSRF token');
      const user = String(body._user ?? 'u-admin');
      const tenant = String(body._tenant ?? 'acme-north');
      const locale = String(body._locale ?? 'en-US');
      const instanceId = String(body._instance_id ?? '');
      const revision = Number(body._revision ?? 0);
      const targetId = String(body._target_id ?? 'page/actions/save');
      // Parse data[field] from formbody
      const data: Record<string, unknown> = {};
      if (body.data && typeof body.data === 'object') {
        Object.assign(data, body.data);
      }
      for (const [k, v] of Object.entries(body)) {
        const m = /^data\[([^\]]+)\]$/.exec(k);
        if (m) data[m[1]!] = v;
      }
      const ctx = await buildCtx(req, opts.panel.id, { user, tenant, locale });
      const res = await opts.dispatcher.dispatch(ctx, {
        protocol_version: '1.0.0',
        request_id: `html-post-${Date.now()}`,
        panel_id: opts.panel.id,
        instance_id: instanceId,
        schema_definition_version: opts.panel.schemaDefinitionVersion ?? '1.0.0',
        base_revision: revision,
        operation: 'action.call',
        target_id: targetId,
        idempotency_key: `idem-html-${Date.now()}`,
        payload: { data },
      });
      const resync = await opts.dispatcher.dispatch(ctx, {
        protocol_version: '1.0.0',
        request_id: `html-resync-${Date.now()}`,
        panel_id: opts.panel.id,
        instance_id: instanceId,
        schema_definition_version: opts.panel.schemaDefinitionVersion ?? '1.0.0',
        base_revision: res.revision,
        operation: 'resync',
        target_id: 'panel/resync',
        payload: {},
      });
      resync.validation_errors = res.validation_errors ?? {};
      resync.effects = res.effects ?? [];
      return reply.type('text/html; charset=utf-8').send(
        renderer.renderDocument(resync, { basePath, csrfToken: csrfSecret, user, tenant, locale }),
      );
    });
  }
}
