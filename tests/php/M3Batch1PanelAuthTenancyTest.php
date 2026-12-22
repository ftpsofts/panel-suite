<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use App\PanelSuite\DemoPanelFactory;
use App\PanelSuite\SchemaBootstrapper;
use Illuminate\Database\Capsule\Manager as Capsule;
use Illuminate\Database\ConnectionInterface;
use PanelSuite\Core\Auth\MfaChallengeService;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\PageDefinition;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\PanelRegistry;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseStateStore;
use PHPUnit\Framework\TestCase;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/DemoPanelFactory.php';
require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';

final class M3Batch1PanelAuthTenancyTest extends TestCase
{
    private ConnectionInterface $db;
    private FixedClock $clock;
    private EloquentPersistenceAdapter $persistence;
    private DatabaseStateStore $stateStore;
    private DatabaseIdempotencyLedger $idempotency;
    private MembershipPolicy $policy;

    protected function setUp(): void
    {
        parent::setUp();
        $capsule = new Capsule;
        $capsule->addConnection([
            'driver' => 'sqlite',
            'database' => ':memory:',
            'prefix' => '',
            'foreign_key_constraints' => true,
        ]);
        $this->db = $capsule->getConnection();
        SchemaBootstrapper::migrateAndSeed($this->db, dirname(__DIR__, 2));

        $this->clock = new FixedClock('2026-12-22T12:00:00Z');
        $this->persistence = new EloquentPersistenceAdapter($this->db);
        $this->stateStore = new DatabaseStateStore($this->db);
        $this->idempotency = new DatabaseIdempotencyLedger($this->db);
        $this->policy = new MembershipPolicy($this->db);
    }

    public function test_multi_panel_isolation_and_missing_default_panel_fails_explicitly(): void
    {
        $registry = new PanelRegistry;
        try {
            $registry->defaultPanel();
            self::fail('Expected missing default panel to throw NOT_FOUND.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::NOT_FOUND, $e->errorCode);
        }

        $admin = DemoPanelFactory::panelDefinition();
        $partner = new PanelDefinition(
            id: 'partner',
            brandName: 'Partner Portal',
            routePrefix: '/partner',
            allowedOrigins: ['https://partner.example.test'],
            colors: ['primary' => '#0f766e'],
        );
        $registry->register($admin, default: true)->register($partner);

        self::assertSame('admin', $registry->defaultPanel()->id);
        self::assertSame('partner', $registry->get('partner')->id);
        self::assertSame(['admin', 'partner'], $registry->ids());

        // Untrusted origin is rejected cleanly before dispatch
        $partnerDispatcher = new PanelDispatcher(
            panel: $partner,
            persistence: $this->persistence,
            stateStore: $this->stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
        );

        $ctxBadOrigin = new RequestContext(
            correlationId: 'corr-bad-origin',
            panelId: 'partner',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 'sess-1',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            trustedOrigin: 'https://evil.example',
            clock: $this->clock,
        );
        try {
            $partnerDispatcher->bootstrap($ctxBadOrigin, 'dashboard');
            self::fail('Expected untrusted origin rejection.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }

        // Cross-panel dispatch rejects foreign panel_id even with valid tenant
        $adminDispatcher = new PanelDispatcher(
            panel: $admin,
            persistence: $this->persistence,
            stateStore: $this->stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
        );
        $ctxAdmin = new RequestContext(
            correlationId: 'corr-admin',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 'sess-1',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );
        $boot = $adminDispatcher->bootstrap($ctxAdmin, 'customers.list');
        try {
            $adminDispatcher->dispatch($ctxAdmin, [
                'protocol_version' => '1.0.0',
                'request_id' => 'req-wrong-panel',
                'panel_id' => 'partner',
                'instance_id' => $boot['instance_id'],
                'schema_definition_version' => '1.0.0',
                'base_revision' => 1,
                'operation' => 'table.query',
                'target_id' => 'customers/table',
                'payload' => [],
            ]);
            self::fail('Expected panel mismatch FORBIDDEN.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }
    }

    public function test_mfa_totp_replay_protection_rate_limit_and_atomic_recovery_codes(): void
    {
        $mfa = new MfaChallengeService;
        $ctx = new RequestContext(
            correlationId: 'corr-mfa-1',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 'sess-mfa-1',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        $secret = 'JBSWY3DPEHPK3PXP';
        $ts = (int) floor($this->clock->nowMillis() / 1000);
        $validCode = MfaChallengeService::computeTotp($secret, $ts);

        // First verification succeeds
        self::assertTrue($mfa->verifyTotp($ctx, $secret, $validCode));
        // Replay in exact same timestep must fail
        self::assertFalse($mfa->verifyTotp($ctx, $secret, $validCode));

        // Recovery code is consumed transactionally once
        $storedHashes = [hash('sha256', 'RECOVERY-ALPHA-01'), hash('sha256', 'RECOVERY-BETA-02')];
        $load = static function (string $actor) use (&$storedHashes): array {
            return $storedHashes;
        };
        $save = static function (string $actor, array $next) use (&$storedHashes): void {
            $storedHashes = $next;
        };

        self::assertTrue($mfa->consumeRecoveryCode($ctx, $this->persistence, 'RECOVERY-ALPHA-01', $load, $save));
        self::assertCount(1, $storedHashes);
        self::assertFalse($mfa->consumeRecoveryCode($ctx, $this->persistence, 'RECOVERY-ALPHA-01', $load, $save));

        // Rate limiting triggers after MAX_ATTEMPTS
        for ($i = 0; $i < MfaChallengeService::MAX_ATTEMPTS - 1; $i++) {
            self::assertFalse($mfa->verifyTotp($ctx, $secret, '000000'));
        }
        try {
            $mfa->verifyTotp($ctx, $secret, '000000');
            self::fail('Expected RATE_LIMITED exception.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::RATE_LIMITED, $e->errorCode);
        }
    }

    public function test_custom_pages_navigation_groups_badges_clusters_and_breadcrumbs(): void
    {
        $basePanel = DemoPanelFactory::panelDefinition();
        $panel = new PanelDefinition(
            id: 'admin',
            brandName: 'Acme Ops',
            routePrefix: '/admin',
            resources: $basePanel->resources,
            navigationGroups: ['Sales', 'Settings'],
            clusters: [['id' => 'BillingCluster', 'label' => 'Billing']],
            colors: ['primary' => '#1d4ed8', 'danger' => '#dc2626'],
            pages: [
                new PageDefinition(
                    slug: 'reports.revenue',
                    label: 'Revenue Report',
                    navigationGroup: 'Sales',
                    cluster: 'BillingCluster',
                    sort: 1,
                    badge: static fn (RequestContext $c): string => 'LIVE',
                    dataProvider: static fn (RequestContext $c): array => ['tenant' => $c->tenantId(), 'kpi' => '$119.48'],
                ),
                new PageDefinition(
                    slug: 'admin.secrets',
                    label: 'Admin Secrets',
                    navigationGroup: 'Settings',
                    sort: 99,
                    canAccess: static fn (RequestContext $c): bool => in_array('admin', $c->principal?->roles ?? [], true),
                ),
            ],
        );

        $dispatcher = new PanelDispatcher(
            panel: $panel,
            persistence: $this->persistence,
            stateStore: $this->stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
        );

        $viewerCtx = new RequestContext(
            correlationId: 'corr-page-viewer',
            panelId: 'admin',
            principal: new Principal('u-viewer', 'panel', 'users', ['viewer']),
            sessionId: 'sess-view',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        $snap = $dispatcher->bootstrap($viewerCtx, 'reports.revenue')['snapshot'];
        self::assertSame('reports.revenue', $snap['page']['slug']);
        self::assertSame('BillingCluster', $snap['page']['cluster']);
        self::assertSame('$119.48', $snap['page']['data']['kpi']);
        self::assertSame('#1d4ed8', $snap['panel']['colors']['primary']);
        self::assertCount(3, $snap['breadcrumbs']);
        self::assertSame('Revenue Report', $snap['breadcrumbs'][2]['label']);

        // Viewer cannot see admin-only custom page in navigation or bootstrap it
        $navSlugs = array_column($snap['navigation'], 'slug');
        self::assertContains('reports.revenue', $navSlugs);
        self::assertNotContains('admin.secrets', $navSlugs);

        try {
            $dispatcher->bootstrap($viewerCtx, 'admin.secrets');
            self::fail('Expected FORBIDDEN on restricted custom page.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }
    }

    public function test_scn15_tenant_switch_and_unauthorized_tenant_denial(): void
    {
        $base = DemoPanelFactory::panelDefinition();
        $panel = new PanelDefinition(
            id: 'admin',
            brandName: 'Acme Admin',
            routePrefix: '/admin',
            resources: $base->resources,
            tenancyRequired: true,
        );
        $dispatcher = new PanelDispatcher(
            panel: $panel,
            persistence: $this->persistence,
            stateStore: $this->stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
        );

        // u-admin belongs to both t-acme and t-beta
        $adminCtx = new RequestContext(
            correlationId: 'corr-scn15-1',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 'sess-scn15',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        $boot = $dispatcher->bootstrap($adminCtx, 'dashboard', requestedInstanceId: 'inst-scn15-acme-adm');
        $switchRes = $dispatcher->dispatch($adminCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn15-1',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn15-acme-adm',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'action.call',
            'target_id' => 'panel/tenant-menu/switch',
            'idempotency_key' => 'idem-scn15-switch-1',
            'payload' => ['target_tenant_slug' => 'beta-south'],
        ]);

        self::assertSame('redirect', $switchRes['effects'][0]['type']);
        self::assertSame('/admin/team/beta-south', $switchRes['effects'][0]['payload']['url']);

        // Reusing invalidated instance after switch fails with 403 FORBIDDEN
        try {
            $dispatcher->dispatch($adminCtx, [
                'protocol_version' => '1.0.0',
                'request_id' => 'req-scn15-2',
                'panel_id' => 'admin',
                'instance_id' => 'inst-scn15-acme-adm',
                'schema_definition_version' => '1.0.0',
                'base_revision' => 2,
                'operation' => 'table.query',
                'target_id' => 'customers/table',
                'payload' => [],
            ]);
            self::fail('Expected invalidated instance to throw FORBIDDEN.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }

        // u-manager only belongs to t-acme; switching to beta-south is denied
        $mgrCtx = new RequestContext(
            correlationId: 'corr-scn15-mgr',
            panelId: 'admin',
            principal: new Principal('u-manager', 'panel', 'users', ['manager']),
            sessionId: 'sess-mgr',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );
        $mgrBoot = $dispatcher->bootstrap($mgrCtx, 'dashboard');
        try {
            $dispatcher->dispatch($mgrCtx, [
                'protocol_version' => '1.0.0',
                'request_id' => 'req-scn15-deny',
                'panel_id' => 'admin',
                'instance_id' => $mgrBoot['instance_id'],
                'schema_definition_version' => '1.0.0',
                'base_revision' => 1,
                'operation' => 'action.call',
                'target_id' => 'panel/tenant-menu/switch',
                'idempotency_key' => 'idem-scn15-deny-1',
                'payload' => ['target_tenant_slug' => 'beta-south'],
            ]);
            self::fail('Expected unauthorized tenant switch denial.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }
    }
}
