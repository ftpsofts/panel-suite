<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use App\PanelSuite\ReferenceDomainPanelFactory;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TableQuery;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Laravel\Storage\LocalStorageAdapter;
use PanelSuite\Persistence\Pdo\PdoIdempotencyLedger;
use PanelSuite\Persistence\Pdo\PdoOutboxStore;
use PanelSuite\Persistence\Pdo\PdoPersistenceAdapter;
use PanelSuite\Persistence\Pdo\PdoSchemaBootstrapper;
use PanelSuite\Persistence\Pdo\PdoStateStore;
use PanelSuite\Slim\Policy\PdoMembershipPolicy;
use PanelSuite\Slim\SlimAppFactory;
use PDO;
use PHPUnit\Framework\TestCase;
use Slim\Psr7\Factory\ServerRequestFactory;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/ReferenceDomainPanelFactory.php';

/**
 * Verifies Slim 4 PSR-7/15 + pure PDO persistence adapter:
 * 1. Supported canonical scenarios pass cleanly via HTTP PSR-7/15 + PanelDispatcher.
 * 2. Unsupported relational-limited capabilities fail explicitly at boot & runtime (501 CAPABILITY_UNSUPPORTED),
 *    with ZERO silent filter omission and ZERO skipped-as-passed scenarios.
 * 3. PSR-15 RequestContext isolation prevents cross-request tenant/user/locale leakage.
 */
final class M5SlimPdoTest extends TestCase
{
    private string $tmpDir;
    private PDO $pdo;
    private PdoPersistenceAdapter $persistence;
    private PanelDispatcher $dispatcher;
    private FixedClock $clock;

    protected function setUp(): void
    {
        parent::setUp();
        $this->tmpDir = sys_get_temp_dir() . '/ps-m5-slim-test-' . bin2hex(random_bytes(4));
        $this->pdo = new PDO('sqlite::memory:');
        PdoSchemaBootstrapper::migrateAndSeed($this->pdo, dirname(__DIR__, 2));
        $this->clock = new FixedClock('2026-12-22T12:00:00Z');
        $this->persistence = new PdoPersistenceAdapter($this->pdo);
        $this->dispatcher = new PanelDispatcher(
            panel: ReferenceDomainPanelFactory::panelDefinition(),
            persistence: $this->persistence,
            stateStore: new PdoStateStore($this->pdo),
            idempotency: new PdoIdempotencyLedger($this->pdo),
            policy: new PdoMembershipPolicy($this->pdo),
            storage: new LocalStorageAdapter($this->tmpDir . '/q', $this->tmpDir . '/d'),
            outbox: new PdoOutboxStore($this->pdo),
        );
    }

    protected function tearDown(): void
    {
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

        return new RequestContext(
            correlationId: 'slim-' . $actor . '-' . $tenantId,
            panelId: 'admin',
            principal: new Principal($actor, 'panel', 'users', [$role]),
            sessionId: 'slim-sess-' . $actor,
            tenant: new TenantContext($tenantId, $slug, $slug),
            clock: $this->clock,
        );
    }

    public function test_pdo_capability_contract_and_explicit_boot_and_query_rejections(): void
    {
        $caps = $this->persistence->capabilities();
        self::assertSame('relational-limited', $caps->tier);
        self::assertTrue($caps->supports('persistence.operations.joins'));
        self::assertTrue($caps->supports('persistence.operations.aggregates_and_counts'));
        self::assertFalse($caps->supports('persistence.operations.pivot_operations'));
        self::assertFalse($caps->supports('persistence.operations.nested_relation_predicates'));
        self::assertFalse($caps->supports('persistence.operations.relation_aggregates'));
        self::assertFalse($caps->supports('persistence.operations.bulk_reorder'));

        // 1. Explicit boot rejection when resource requires pivot_operations on PDO adapter
        $pivotPanel = new PanelDefinition(
            id: 'strict-pivot-panel',
            brandName: 'Pivot Panel',
            routePrefix: '/admin',
            resources: [
                'products' => new ResourceDefinition(
                    slug: 'products',
                    label: 'Product',
                    pluralLabel: 'Products',
                    table: 'products',
                    fields: [],
                    columns: [],
                    requiredCapabilities: ['persistence.operations.pivot_operations'],
                ),
            ],
        );
        try {
            new PanelDispatcher(
                panel: $pivotPanel,
                persistence: $this->persistence,
                stateStore: new PdoStateStore($this->pdo),
                idempotency: new PdoIdempotencyLedger($this->pdo),
                policy: new PdoMembershipPolicy($this->pdo),
            );
            self::fail('Expected boot rejection for unsupported pivot_operations capability');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::CAPABILITY_UNSUPPORTED, $e->errorCode);
        }

        // 2. Explicit query rejection on unsupported relation_aggregates / nested_relation_predicates (zero silent drop!)
        $admin = $this->ctx('u-admin', 't-acme', 'admin');
        try {
            $this->persistence->queryRecords($admin, 'customers', new TableQuery(
                queryBuilderAst: [
                    'combinator' => 'and',
                    'rules' => [
                        ['constraint' => 'orders', 'operator' => 'relation_count_gte', 'value' => 1],
                    ],
                ],
                allowedConstraints: ['orders'],
            ));
            self::fail('Expected CAPABILITY_UNSUPPORTED for relation_count_gte on PDO');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::CAPABILITY_UNSUPPORTED, $e->errorCode);
            self::assertSame(422, $e->errorCode->httpStatus());
        }

        // 3. Explicit pivot operation rejection (SCN-10 explicitly reported as unsupported, never skipped as pass)
        try {
            $this->persistence->attachPivot($admin, 'product_tags', 'product_id', 'prod-01', 'tag_id', 'tag-01');
            self::fail('Expected CAPABILITY_UNSUPPORTED for attachPivot on PDO');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::CAPABILITY_UNSUPPORTED, $e->errorCode);
        }

        // 4. Explicit bulk_reorder rejection
        try {
            $this->persistence->reorderRecords($admin, 'products', ['prod-01', 'prod-02']);
            self::fail('Expected CAPABILITY_UNSUPPORTED for reorderRecords on PDO');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::CAPABILITY_UNSUPPORTED, $e->errorCode);
        }
    }

    public function test_slim_psr7_supported_scenarios_csrf_csp_and_context_isolation(): void
    {
        $factory = new ServerRequestFactory;
        $built = SlimAppFactory::create(
            panel: ReferenceDomainPanelFactory::panelDefinition(),
            repoRoot: dirname(__DIR__, 2),
            dbPath: ':memory:',
            basePath: '/admin-proxy',
            mode: 'html',
            storageRoot: $this->tmpDir . '/app-store',
            clock: $this->clock,
        );
        /** @var \Slim\App $app */
        $app = $built['app'];

        // Capabilities endpoint reports relational-limited accurately
        $capRes = $app->handle($factory->createServerRequest('GET', '/admin-proxy/panels/admin/capabilities'));
        self::assertSame(200, $capRes->getStatusCode());
        $capJson = json_decode((string) $capRes->getBody(), true, 512, JSON_THROW_ON_ERROR);
        self::assertSame('slim-psr7', $capJson['runtime']['runtime_id']);
        self::assertSame('relational-limited', $capJson['persistence']['tier']);

        // Bootstrap as u-viewer (tax_id masked, read-only actions only)
        $bootReq = $factory->createServerRequest('GET', '/admin-proxy/panels/admin/bootstrap?route=customers.list')
            ->withHeader('X-Panel-User', 'u-viewer')
            ->withHeader('X-Panel-Tenant', 'acme-north')
            ->withHeader('X-Panel-Session', 'sess-v1');
        $bootRes = $app->handle($bootReq);
        self::assertSame(200, $bootRes->getStatusCode());
        $bootJson = json_decode((string) $bootRes->getBody(), true, 512, JSON_THROW_ON_ERROR);
        $instViewer = $bootJson['instance_id'];
        self::assertArrayNotHasKey('raw', $bootJson['snapshot']['table']['rows'][0]['cells']['tax_id']);
        self::assertSame('***-001', $bootJson['snapshot']['table']['rows'][0]['cells']['tax_id']['display']);

        // Viewer attempt to delete row -> 403 FORBIDDEN (PSR-15 context strictly isolated)
        $delReq = $factory->createServerRequest('POST', '/admin-proxy/panels/admin/intents')
            ->withHeader('X-Panel-User', 'u-viewer')
            ->withHeader('X-Panel-Tenant', 'acme-north')
            ->withHeader('X-Panel-Session', 'sess-v1')
            ->withHeader('Content-Type', 'application/json');
        $delReq->getBody()->write(json_encode([
            'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
            'request_id' => 'slim-del-denied',
            'panel_id' => 'admin',
            'instance_id' => $instViewer,
            'schema_definition_version' => '1.0.0',
            'base_revision' => $bootJson['revision'],
            'operation' => 'action.call',
            'target_id' => 'table/rows/delete#c-1',
            'idempotency_key' => 'idem-slim-deny',
            'payload' => [],
        ], JSON_THROW_ON_ERROR));
        $delReq->getBody()->rewind();
        self::assertSame(403, $app->handle($delReq)->getStatusCode());

        // Immediately handle next request with Beta South Admin (u-beta-only) -> zero leakage from previous u-viewer / acme-north
        $betaReq = $factory->createServerRequest('GET', '/admin-proxy/panels/admin/bootstrap?route=customers.list')
            ->withHeader('X-Panel-User', 'u-beta-only')
            ->withHeader('X-Panel-Tenant', 'beta-south')
            ->withHeader('X-Panel-Session', 'sess-beta');
        $betaRes = $app->handle($betaReq);
        self::assertSame(200, $betaRes->getStatusCode());
        $betaJson = json_decode((string) $betaRes->getBody(), true, 512, JSON_THROW_ON_ERROR);
        self::assertSame('beta-south', $betaJson['snapshot']['panel']['tenant']['slug']);
        self::assertNotEmpty($betaJson['snapshot']['table']['rows']);
        foreach ($betaJson['snapshot']['table']['rows'] as $row) {
            self::assertStringNotContainsString('acme', strtolower((string) ($row['id'] ?? '')));
        }

        // Cross-tenant denied (u-viewer in beta-south -> 403)
        $crossReq = $factory->createServerRequest('GET', '/admin-proxy/panels/admin/bootstrap?route=customers.list')
            ->withHeader('X-Panel-User', 'u-viewer')
            ->withHeader('X-Panel-Tenant', 'beta-south');
        self::assertSame(403, $app->handle($crossReq)->getStatusCode());

        // HTML SSR returns strict CSP without unsafe-eval & fragment POST without valid CSRF fails 403
        $htmlRes = $app->handle($factory->createServerRequest('GET', '/admin-proxy/?user=u-admin&tenant=acme-north&route=customers.list'));
        self::assertSame(200, $htmlRes->getStatusCode());
        $csp = $htmlRes->getHeaderLine('Content-Security-Policy');
        self::assertStringContainsString("object-src 'none'", $csp);
        self::assertStringNotContainsString('unsafe-eval', $csp);
        self::assertStringContainsString('ps-html-root', (string) $htmlRes->getBody());

        $badCsrfReq = $factory->createServerRequest('POST', '/admin-proxy/panels/admin/intents')
            ->withHeader('X-Panel-User', 'u-admin')
            ->withHeader('X-Panel-Tenant', 'acme-north')
            ->withHeader('X-Panel-Html-Fragment', '1')
            ->withHeader('X-CSRF-Token', 'invalid-csrf-token');
        $badCsrfReq->getBody()->write('{}');
        $badCsrfReq->getBody()->rewind();
        self::assertSame(403, $app->handle($badCsrfReq)->getStatusCode());
    }

    public function test_slim_pdo_crud_dependent_field_idempotency_and_flt03_crash_recovery(): void
    {
        $mgr = $this->ctx('u-manager', 't-acme', 'manager');
        $admin = $this->ctx('u-admin', 't-acme', 'admin');

        // SCN-02: Create customer with dependent field + outbox enqueue
        $s2Boot = $this->dispatcher->bootstrap($mgr, 'customers.create');
        $s2Upd = $this->dispatcher->dispatch($mgr, [
            'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
            'request_id' => 'slim-2u',
            'panel_id' => 'admin',
            'instance_id' => $s2Boot['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'field.update',
            'target_id' => 'form/country_code',
            'payload' => ['value' => 'CA'],
        ]);
        self::assertSame('form/notes', $s2Upd['server_mutations'][0]['path']);

        $created = $this->dispatcher->dispatch($mgr, [
            'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
            'request_id' => 'slim-2c',
            'panel_id' => 'admin',
            'instance_id' => $s2Boot['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => 2,
            'operation' => 'action.call',
            'target_id' => 'page/actions/create',
            'idempotency_key' => 'idem-slim-scn02',
            'payload' => ['data' => ['name' => 'Slim PDO Customer', 'email' => 'slim-pdo@example.test', 'country_code' => 'CA', 'credit_limit' => '450.00']],
        ]);
        self::assertSame('customers.edit', $created['effects'][1]['payload']['route_id']);

        // Replay exact idempotency_key -> single domain mutation, identical effect
        $replay = $this->dispatcher->dispatch($mgr, [
            'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
            'request_id' => 'slim-2c-replay',
            'panel_id' => 'admin',
            'instance_id' => $s2Boot['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => $created['revision'],
            'operation' => 'action.call',
            'target_id' => 'page/actions/create',
            'idempotency_key' => 'idem-slim-scn02',
            'payload' => ['data' => ['name' => 'Slim PDO Customer', 'email' => 'slim-pdo@example.test', 'country_code' => 'CA', 'credit_limit' => '450.00']],
        ]);
        self::assertSame($created['effects'], $replay['effects']);
        self::assertSame(1, (int) $this->pdo->query("SELECT COUNT(*) FROM customers WHERE email = 'slim-pdo@example.test'")->fetchColumn());

        // Single-hop relation sort on orders (supported by PDO capabilities)
        $ordBoot = $this->dispatcher->bootstrap($admin, 'orders.list');
        $ordQuery = $this->dispatcher->dispatch($admin, [
            'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
            'request_id' => 'slim-ord-q',
            'panel_id' => 'admin',
            'instance_id' => $ordBoot['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'table.query',
            'target_id' => 'orders/table',
            'payload' => ['sort' => 'customer.name', 'direction' => 'asc'],
        ]);
        self::assertSame(2, $ordQuery['revision']);

        // Dispatcher enforces explicit capability denial on SCN-10 pivot relation load via PDO
        try {
            $prodBoot = $this->dispatcher->bootstrap($admin, 'products.edit', 'p-1');
            $this->dispatcher->dispatch($admin, [
                'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
                'request_id' => 'slim-scn10-unsupported',
                'panel_id' => 'admin',
                'instance_id' => $prodBoot['instance_id'],
                'schema_definition_version' => '1.0.0',
                'base_revision' => 1,
                'operation' => 'action.call',
                'target_id' => 'relations/tags/actions/attach',
                'idempotency_key' => 'idem-slim-pivot',
                'payload' => ['related_id' => 'tag-1'],
            ]);
            self::fail('Expected CAPABILITY_UNSUPPORTED when loading/attaching pivot relations on PDO.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::CAPABILITY_UNSUPPORTED, $e->errorCode);
        }

        // FLT-03 simulated crash after PDO commit -> retry recovers state cleanly
        $crashed = false;
        $this->dispatcher->setAfterDbCommitHook(function () use (&$crashed): void {
            if (! $crashed) {
                $crashed = true;
                throw new \RuntimeException('Simulated worker crash after PDO commit');
            }
        });
        $crashBoot = $this->dispatcher->bootstrap($admin, 'customers.create');
        try {
            $this->dispatcher->dispatch($admin, [
                'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
                'request_id' => 'slim-crash-1',
                'panel_id' => 'admin',
                'instance_id' => $crashBoot['instance_id'],
                'schema_definition_version' => '1.0.0',
                'base_revision' => 1,
                'operation' => 'action.call',
                'target_id' => 'page/actions/create',
                'idempotency_key' => 'idem-slim-flt03',
                'payload' => ['data' => ['name' => 'Crash PDO', 'email' => 'crash-pdo@example.test', 'country_code' => 'US', 'credit_limit' => '100.00']],
            ]);
            self::fail('Expected simulated crash');
        } catch (\RuntimeException) {
        }
        $recovered = $this->dispatcher->dispatch($admin, [
            'protocol_version' => PanelDispatcher::PROTOCOL_VERSION,
            'request_id' => 'slim-crash-retry',
            'panel_id' => 'admin',
            'instance_id' => $crashBoot['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'action.call',
            'target_id' => 'page/actions/create',
            'idempotency_key' => 'idem-slim-flt03',
            'payload' => ['data' => ['name' => 'Crash PDO', 'email' => 'crash-pdo@example.test', 'country_code' => 'US', 'credit_limit' => '100.00']],
        ]);
        self::assertSame('customers.edit', $recovered['effects'][1]['payload']['route_id']);
        self::assertSame(1, (int) $this->pdo->query("SELECT COUNT(*) FROM customers WHERE email = 'crash-pdo@example.test'")->fetchColumn());
    }
}
