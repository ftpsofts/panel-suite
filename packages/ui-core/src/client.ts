import { DraftReconciler } from './reconciler.js';
import type { IntentRequest, IntentResponse } from './types.js';

export interface ClientConfig {
  baseUrl: string;
  panelId: string;
  tenant?: string;
  user?: string;
  locale?: string;
  timezone?: string;
  csrfToken?: string;
  fetchImpl?: typeof fetch;
}

export class PanelHttpClient {
  public readonly reconciler = new DraftReconciler();
  public instanceId: string | null = null;
  public schemaDefinitionVersion = '1.0.0';
  private fetchFn: typeof fetch;
  private reqCounter = 0;

  constructor(public readonly config: ClientConfig) {
    this.fetchFn = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.config.user) h['X-Panel-User'] = this.config.user;
    if (this.config.tenant) h['X-Panel-Tenant'] = this.config.tenant;
    if (this.config.locale) h['X-Panel-Locale'] = this.config.locale;
    if (this.config.timezone) h['X-Panel-Timezone'] = this.config.timezone;
    if (this.config.csrfToken) h['X-CSRF-Token'] = this.config.csrfToken;
    return h;
  }

  private nextRequestId(): string {
    this.reqCounter += 1;
    return `req-${Date.now()}-${this.reqCounter}`;
  }

  public async bootstrap(routeId: string, recordId?: string | null): Promise<IntentResponse> {
    const params = new URLSearchParams({ route: routeId });
    if (recordId) {
      params.set('record_id', recordId);
    }
    const url = `${this.config.baseUrl}/panels/${this.config.panelId}/bootstrap?${params.toString()}`;
    const res = await this.fetchFn(url, { method: 'GET', headers: this.headers() });
    const data = (await res.json()) as IntentResponse;
    if (res.ok && !data.error) {
      this.instanceId = data.instance_id;
      this.schemaDefinitionVersion = data.schema_definition_version;
      this.reconciler.drafts = {};
      this.reconciler.conflicts = {};
      this.reconciler.revision = 0;
      this.reconciler.acknowledged = null;
      this.reconciler.applyResponse(data);
    }
    return data;
  }

  public async sendIntent(
    operation: IntentRequest['operation'],
    targetId: string,
    payload: Record<string, unknown>,
    opts?: { editSeq?: number; idempotencyKey?: string },
  ): Promise<IntentResponse> {
    if (!this.instanceId) {
      throw new Error('Cannot send intent before bootstrap.');
    }

    const body: IntentRequest = {
      protocol_version: '1.0.0',
      request_id: this.nextRequestId(),
      panel_id: this.config.panelId,
      instance_id: this.instanceId,
      schema_definition_version: this.schemaDefinitionVersion,
      base_revision: this.reconciler.revision,
      operation,
      target_id: targetId,
      ...(opts?.editSeq !== undefined ? { edit_seq: opts.editSeq } : {}),
      ...(opts?.idempotencyKey ? { idempotency_key: opts.idempotencyKey } : {}),
      payload,
    };

    const url = `${this.config.baseUrl}/panels/${this.config.panelId}/intents`;
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
    });

    const data = (await res.json()) as IntentResponse;
    if (res.ok && !data.error) {
      const outcome = this.reconciler.applyResponse(data);
      if (outcome === 'resync_needed') {
        return this.resync();
      }
    } else if (data.error?.code === 'REVISION_CONFLICT') {
      await this.resync();
    }
    return data;
  }

  public async resync(): Promise<IntentResponse> {
    if (!this.instanceId) {
      throw new Error('Cannot resync before bootstrap.');
    }
    const body: IntentRequest = {
      protocol_version: '1.0.0',
      request_id: this.nextRequestId(),
      panel_id: this.config.panelId,
      instance_id: this.instanceId,
      schema_definition_version: this.schemaDefinitionVersion,
      base_revision: this.reconciler.revision,
      operation: 'resync',
      target_id: 'panel/resync',
      payload: {},
    };
    const url = `${this.config.baseUrl}/panels/${this.config.panelId}/intents`;
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as IntentResponse;
    if (res.ok && !data.error) {
      this.reconciler.applyResponse(data);
    }
    return data;
  }
}
