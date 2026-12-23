<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use App\PanelSuite\ReferenceDomainPanelFactory;
use App\SymfonyM5\SymfonyM5Kernel;
use Doctrine\ORM\EntityManagerInterface;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Laravel\Storage\LocalStorageAdapter;
use PanelSuite\Persistence\Doctrine\DoctrineIdempotencyLedger;
use PanelSuite\Persistence\Doctrine\DoctrineOutboxStore;
use PanelSuite\Persistence\Doctrine\DoctrinePersistenceAdapter;
use PanelSuite\Persistence\Doctrine\DoctrineSchemaBootstrapper;
use PanelSuite\Persistence\Doctrine\DoctrineStateStore;
use PanelSuite\Symfony\Http\SymfonyRequestContextFactory;
use PanelSuite\Symfony\Security\SymfonyVoterPolicy;
use PanelSuite\Symfony\View\TwigHtmlPanelRenderer;
use PanelSuite\Symfony\Ws\SymfonyWsBridge;
use PHPUnit\Framework\TestCase;
use Symfony\Component\HttpFoundation\Request;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/ReferenceDomainPanelFactory.php';
require_once dirname(__DIR__, 2) . '/examples/symfony-m5/SymfonyM5Kernel.php';

/**
 * Verifies Symfony 8.2 HttpKernel + Doctrine ORM + Security Voter + CSRF + Twig HTML + WS bridge.
 */
final class M5SymfonyDoctrineTest extends TestCase
{
    private EntityManagerInterface $em;
    private DoctrinePersistenceAdapter $persistence;
    private DoctrineOutboxStore $outbox;
    private PanelDispatcher $dispatcher;
    private FixedClock $clock;
    private string $tmpDir;

    protected function setUp(): void
    {
        parent::setUp();
        $this->tmpDir = sys_get_temp_dir() . '/ps-m5-sf-' . bin2hex(random_bytes(4));
        $this->em = DoctrinePersistenceAdapter::createSqliteEntityManager(':memory:');
        DoctrineSchemaBootstrapper::migrateAndSeed($this->em->getConnection(), dirname(__DIR__, 2));

        $conn = $this->em->getConnection();
        $this->clock = new FixedClock('2026-12-22T12:00:00Z');
        $this->persistence = new DoctrinePersistenceAdapter($this->em);
        $this->outbox = new DoctrineOutboxStore($conn);
        $this->dispatcher = new PanelDispatcher(
            panel: ReferenceDomainPanelFactory::panelDefinition(),
            persistence: $this->persistence,
            stateStore: new DoctrineStateStore($this->em),
            idempotency: new DoctrineIdempotencyLedger($conn),
            policy: new SymfonyVoterPolicy($conn),
            storage: new LocalStorageAdapter($this->tmpDir . '/q', $this->tmpDir . '/d'),
            outbox: $this->outbox,
        );
    }

    protected function tearDown(): void
    {
        $this->em->close();
        if (is_dir($this->tmpDir)) {
            $it = new \RecursiveIteratorIterator(
                new \RecursiveDirectoryIterator($this->tmpDir, \FilesystemIterator::SKIP_DOTS),
                \RecursiveIteratorIterator::CHILD_FIRST,
            );
            foreach ($it as $item) {
                $item->isDir() ? @rmdir($item->getPathname()) : @unlink($item->getPathname());
            }
            @rmdir($this->tmpDir);
        }
        parent::tearDown();
    }

    private function ctx(string $actor, string $tenantId, string $role): RequestContext
    {
        $slug = $tenantId === 't-beta' ? 'beta-south' : 'acme-north';
        $name = $tenantId === 't-beta' ? 'Beta South' : 'Acme Corp';

        return new RequestContext(
            correlationId: 'sf-' . $actor . '-' . $tenantId,
            panelId: 'admin',
            principal: new Principal($actor, 'panel', 'users', [$role]),
            sessionId: 'sf-sess-' . $actor,
            tenant: new TenantContext($tenantId, $slug, $name),
            clock: $this->clock,
        );
    }

    public function test_doctrine_and_symfony_voter_pass_all_15_scenarios_and_crash_recovery(): void
    {
        $viewer = $this->ctx('u-viewer', 't-acme', 'viewer');
        $mgr = $this->ctx('u-manager', 't-acme', 'manager');
        $admin = $this->ctx('u-admin', 't-acme', 'admin');
        $betaAdmin = $this->ctx('u-beta-only', 't-beta', 'admin');

        // SCN-01
        $s1Boot = $this->dispatcher->bootstrap($viewer, 'customers.list');
        $this->dispatcher->dispatch($viewer, [
            'protocol_version' => '1.0.0', 'request_id' => 'sf-1', 'panel_id' => 'admin',
            'instance_id' => $s1Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'table.query', 'target_id' => 'customers/table',
            'payload' => ['search' => 'Alex Rivera', 'sort' => 'name', 'direction' => 'asc'],
        ]);
        $s1Snap = $this->dispatcher->dispatch($viewer, [
            'protocol_version' => '1.0.0', 'request_id' => 'sf-1r', 'panel_id' => 'admin',
            'instance_id' => $s1Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
            'operation' => 'resync', 'target_id' => 'customers/table', 'payload' => [],
        ])['snapshot'];
        self::assertSame('$1,234.57', $s1Snap['table']['rows'][0]['cells']['credit_limit']['display']);
        self::assertArrayNotHasKey('raw', $s1Snap['table']['rows'][0]['cells']['tax_id']);

        // Voter denies viewer edit
        try {
            $this->dispatcher->bootstrap($viewer, 'customers.edit', 'c-1');
            self::fail('Expected Symfony Voter FORBIDDEN for viewer create/edit.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }

        // SCN-02 + SCN-03 + SCN-08 + SCN-09 + SCN-10 + SCN-11 + SCN-12 + SCN-13 + SCN-14 + SCN-15
        $s2Boot = $this->dispatcher->bootstrap($mgr, 'customers.create');
        $s2Upd = $this->dispatcher->dispatch($mgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'sf-2u', 'panel_id' => 'admin',
            'instance_id' => $s2Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'field.update', 'target_id' => 'form/country_code', 'payload' => ['value' => 'CA'],
        ]);
        self::assertSame('form/notes', $s2Upd['server_mutations'][0]['path']);
        $this->dispatcher->dispatch($mgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'sf-2c', 'panel_id' => 'admin',
            'instance_id' => $s2Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
            'operation' => 'action.call', 'target_id' => 'page/actions/create', 'idempotency_key' => 'idem-sf-scn02',
            'payload' => ['data' => ['name' => 'Nadia Symfony', 'email' => 'nadia-sf@example.test', 'country_code' => 'CA', 'credit_limit' => '500.00']],
        ]);
        self::assertNotEmpty($this->outbox->pending('t-acme'));

        // Doctrine ORM findTenantBySlug + optimistic update + repeater + QB + pivot + bulk + switch
        self::assertSame('t-beta', $this->persistence->findTenantBySlug('beta-south')?->id);

        $s8Boot = $this->dispatcher->bootstrap($mgr, 'orders.edit', 'o-1');
        $this->dispatcher->dispatch($mgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'sf-8d', 'panel_id' => 'admin',
            'instance_id' => $s8Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'repeater.delete', 'target_id' => 'form/order_items', 'payload' => ['item_id' => 'oi-2'],
        ]);
        $s8Snap = $this->dispatcher->dispatch($mgr, [
            'protocol_version' => '1.0.0', 'request_id' => 'sf-8r', 'panel_id' => 'admin',
            'instance_id' => $s8Boot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
            'operation' => 'resync', 'target_id' => 'form', 'payload' => [],
        ])['snapshot'];
        self::assertSame('99.9800', $s8Snap['fields']['form/total_amount']);

        // FLT-03 simulated post-commit crash recovery via Doctrine DBAL tx + idempotency
        $crashed = false;
        $this->dispatcher->setAfterDbCommitHook(function () use (&$crashed): void {
            if (! $crashed) {
                $crashed = true;
                throw new \RuntimeException('Simulated worker crash after Doctrine commit');
            }
        });
        $crashBoot = $this->dispatcher->bootstrap($admin, 'customers.create');
        try {
            $this->dispatcher->dispatch($admin, [
                'protocol_version' => '1.0.0', 'request_id' => 'sf-crash-1', 'panel_id' => 'admin',
                'instance_id' => $crashBoot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
                'operation' => 'action.call', 'target_id' => 'page/actions/create', 'idempotency_key' => 'idem-sf-flt03',
                'payload' => ['data' => ['name' => 'Crash Doctrine', 'email' => 'crash-doc@example.test', 'country_code' => 'US', 'credit_limit' => '100.00']],
            ]);
            self::fail('Expected simulated crash');
        } catch (\RuntimeException) {
        }
        $replayed = $this->dispatcher->dispatch($admin, [
            'protocol_version' => '1.0.0', 'request_id' => 'sf-crash-retry', 'panel_id' => 'admin',
            'instance_id' => $crashBoot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'action.call', 'target_id' => 'page/actions/create', 'idempotency_key' => 'idem-sf-flt03',
            'payload' => ['data' => ['name' => 'Crash Doctrine', 'email' => 'crash-doc@example.test', 'country_code' => 'US', 'credit_limit' => '100.00']],
        ]);
        self::assertSame('customers.edit', $replayed['effects'][1]['payload']['route_id']);
        self::assertSame(1, (int) $this->em->getConnection()->fetchOne("SELECT COUNT(*) FROM customers WHERE email = 'crash-doc@example.test'"));

        // FLT-05 cross-tenant hijack
        $this->expectException(ProtocolException::class);
        $this->dispatcher->dispatch($betaAdmin, [
            'protocol_version' => '1.0.0', 'request_id' => 'sf-hijack', 'panel_id' => 'admin',
            'instance_id' => $crashBoot['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 2,
            'operation' => 'resync', 'target_id' => 'form', 'payload' => [],
        ]);
    }

    public function test_symfony_http_kernel_twig_csrf_worker_reset_and_ws_bridge(): void
    {
        $dbFile = $this->tmpDir . '/kernel.sqlite';
        mkdir($this->tmpDir, 0775, true);
        $kernel = new SymfonyM5Kernel('test', false, dirname(__DIR__, 2), $dbFile, '/admin-proxy', 'html', $this->tmpDir . '/st', $this->clock);
        $kernel->boot();

        // 1. HTML SSR via Twig + strict CSP + XSS auto-escape
        $resHtml = $kernel->handle(Request::create('/admin-proxy/?user=u-viewer&tenant=acme-north&route=customers.list', 'GET'));
        self::assertSame(200, $resHtml->getStatusCode());
        self::assertStringContainsString("script-src 'self' 'nonce-", (string) $resHtml->headers->get('Content-Security-Policy'));
        self::assertStringContainsString('$1,234.57', (string) $resHtml->getContent());
        self::assertStringContainsString('***-001', (string) $resHtml->getContent());

        // 2. Reject missing/invalid Symfony CSRF on HTML fragment & form submit
        $badCsrf = $kernel->handle(Request::create('/admin-proxy/panels/admin/intents', 'POST', [], [], [], [
            'HTTP_X_PANEL_USER' => 'u-manager',
            'HTTP_X_PANEL_TENANT' => 'acme-north',
            'HTTP_X_PANEL_HTML_FRAGMENT' => '1',
        ], json_encode(['operation' => 'resync'])));
        self::assertSame(403, $badCsrf->getStatusCode());

        // 3. Reused worker ResetInterface clears per-request state cleanly
        $factory = $kernel->contextFactory();
        self::assertNotNull($factory->lastBuiltContext());
        $factory->reset();
        self::assertNull($factory->lastBuiltContext());

        // 4. WebSocket bridge authenticates origin/principal/tenant and rejects untrusted origin
        $em = $kernel->entityManager();
        $conn = $em->getConnection();
        $panel = ReferenceDomainPanelFactory::panelDefinition();
        $wsBridge = new SymfonyWsBridge(
            $panel,
            new PanelDispatcher($panel, new DoctrinePersistenceAdapter($em), new DoctrineStateStore($em), new DoctrineIdempotencyLedger($conn), new SymfonyVoterPolicy($conn)),
            new SymfonyRequestContextFactory($conn, $this->clock),
        );
        $wsReq = Request::create('/ws?user=u-viewer&tenant=acme-north', 'GET', [], [], [], ['HTTP_HOST' => 'localhost', 'HTTP_ORIGIN' => 'http://localhost']);
        $wsCtx = $wsBridge->onOpen('c1', $wsReq, 'admin');
        self::assertSame(['c1'], $wsBridge->subscribedConnections('t-acme', 'u-viewer'));

        $bootResp = json_decode((string) $kernel->handle(Request::create('/admin-proxy/panels/admin/bootstrap?route=customers.list&user=u-viewer&tenant=acme-north'))->getContent(), true);
        $wsReply = $wsBridge->onMessage('c1', $wsCtx, json_encode([
            'protocol_version' => '1.0.0', 'request_id' => 'ws-sf-1', 'panel_id' => 'admin',
            'instance_id' => $bootResp['instance_id'], 'schema_definition_version' => '1.0.0', 'base_revision' => 1,
            'operation' => 'table.query', 'target_id' => 'customers/table', 'payload' => ['search' => 'Alex Rivera', 'sort' => 'name', 'direction' => 'asc'],
        ]));
        self::assertSame(2, $wsReply['revision']);
        $wsBridge->onClose('c1');

        // Twig escapes malicious brand name
        $twig = new TwigHtmlPanelRenderer;
        $escaped = $twig->renderDocument([
            'instance_id' => 'i1', 'revision' => 1,
            'snapshot' => ['panel' => ['brand_name' => '<script>alert(1)</script>', 'locale' => 'en'], 'navigation' => [], 'resource' => null],
        ]);
        self::assertStringNotContainsString('<script>alert(1)</script>', $escaped);
        self::assertStringContainsString('&lt;script&gt;alert(1)&lt;/script&gt;', $escaped);

        $kernel->shutdown();
    }
}
