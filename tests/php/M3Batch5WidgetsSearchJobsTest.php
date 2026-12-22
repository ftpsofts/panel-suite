<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use App\PanelSuite\SchemaBootstrapper;
use Illuminate\Database\Capsule\Manager as Capsule;
use Illuminate\Database\ConnectionInterface;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Formatting\DisplayFormatter;
use PanelSuite\Core\Jobs\ImportExportService;
use PanelSuite\Core\Plugins\ExtensionHookRegistry;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\NotificationService;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\ColumnDefinition;
use PanelSuite\Core\Schema\FieldDefinition;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Core\Schema\WidgetDefinition;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseStateStore;
use PHPUnit\Framework\TestCase;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';

final class M3Batch5WidgetsSearchJobsTest extends TestCase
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

    public function test_scn12_scn13_widgets_and_scoped_global_search(): void
    {
        $customers = new ResourceDefinition(
            slug: 'customers',
            label: 'Customer',
            pluralLabel: 'Customers',
            table: 'customers',
            fields: [new FieldDefinition(name: 'name', label: 'Name', type: 'text')],
            columns: [new ColumnDefinition(name: 'name', label: 'Name', searchable: true)],
            searchableColumns: ['name', 'email'],
            sortableColumns: ['id', 'name'],
        );
        $orders = new ResourceDefinition(
            slug: 'orders',
            label: 'Order',
            pluralLabel: 'Orders',
            table: 'orders',
            fields: [],
            columns: [],
            searchableColumns: ['order_number'],
            sortableColumns: ['id', 'order_number'],
        );

        $revenueWidget = new WidgetDefinition(
            id: 'revenue-stats',
            kind: 'stats',
            label: 'Revenue Stats',
            lazy: true,
            pollIntervalSeconds: 30,
            requiredCapabilities: ['persistence.operations.aggregates_and_counts'],
            canView: static fn (RequestContext $c): bool => in_array('admin', $c->principal?->roles ?? [], true),
            dataProvider: static function (RequestContext $c, PersistencePort $p, DisplayFormatter $fmt): array {
                $sums = $p instanceof EloquentPersistenceAdapter
                    ? $p->summarizeRecords($c, 'orders', new \PanelSuite\Core\Contracts\TableQuery(), [['column' => 'total_amount', 'type' => 'sum']])
                    : ['total_amount.sum' => 0];
                $rawSum = (float) ($sums['total_amount.sum'] ?? 0);

                return [
                    'stats' => [
                        'total_revenue' => $fmt->formatValue($rawSum, 'currency', $c),
                    ],
                ];
            },
        );

        $hooks = (new ExtensionHookRegistry)
            ->registerPlugin('core-ext', hooks: ['search.results' => static fn (array $r): array => $r])
            ->registerPlugin('audit-ext', dependencies: ['core-ext']);
        self::assertSame(['core-ext', 'audit-ext'], $hooks->resolvedOrder());

        $panel = new PanelDefinition(
            id: 'admin',
            brandName: 'Acme',
            resources: ['customers' => $customers, 'orders' => $orders],
            widgets: [$revenueWidget],
        );
        $dispatcher = new PanelDispatcher(
            panel: $panel,
            persistence: $this->persistence,
            stateStore: $this->stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
            extensions: $hooks,
        );

        $adminCtx = new RequestContext(
            correlationId: 'corr-scn12',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 'sess-12',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );
        $viewerCtx = new RequestContext(
            correlationId: 'corr-scn12-v',
            panelId: 'admin',
            principal: new Principal('u-viewer', 'panel', 'users', ['viewer']),
            sessionId: 'sess-12v',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        // SCN-12: Direct widget bootstrap succeeds for admin and formats $119.48 excluding t-beta
        $wBoot = $dispatcher->bootstrap($adminCtx, 'dashboard/widgets/revenue-stats', requestedInstanceId: 'inst-scn12-acme-adm');
        self::assertSame('$119.48', $wBoot['snapshot']['widget']['data']['stats']['total_revenue']['display']);

        // Unauthorized viewer is denied direct widget access
        try {
            $dispatcher->bootstrap($viewerCtx, 'dashboard/widgets/revenue-stats');
            self::fail('Expected FORBIDDEN for viewer on admin widget.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }

        // SCN-13: Global search scopes strictly to t-acme (only c-1, excludes c-3 in t-beta)
        $dashBoot = $dispatcher->bootstrap($adminCtx, 'dashboard', requestedInstanceId: 'inst-scn13-acme-adm');
        $searchRes = $dispatcher->dispatch($adminCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn13-1',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn13-acme-adm',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'search.query',
            'target_id' => 'panel/global-search',
            'payload' => ['query' => 'Alex Rivera', 'limit_per_resource' => 5],
        ]);
        $hits = $searchRes['effects'][0]['payload']['results']['customers'] ?? [];
        self::assertCount(1, $hits);
        self::assertSame('c-1', $hits[0]['id']);
    }

    public function test_notifications_import_export_security_and_plugin_cycles(): void
    {
        $notify = new NotificationService($this->persistence);
        $adminCtx = new RequestContext(
            correlationId: 'corr-ntf',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 'sess-ntf',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );
        $viewerCtx = new RequestContext(
            correlationId: 'corr-ntf-v',
            panelId: 'admin',
            principal: new Principal('u-viewer', 'panel', 'users', ['viewer']),
            sessionId: 'sess-ntf-v',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        $created = $notify->sendToActorInbox($adminCtx, 'Export ready', 'Download orders CSV');
        $inbox = $notify->listInbox($adminCtx, unreadOnly: true);
        self::assertContains($created['id'], array_column($inbox, 'id'));

        // Another user cannot mark u-admin's notification read
        try {
            $notify->markRead($viewerCtx, $created['id']);
            self::fail('Expected FORBIDDEN marking foreign notification read.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }
        $read = $notify->markRead($adminCtx, $created['id']);
        self::assertNotNull($read['read_at']);

        // CSV Formula Injection escaping + Export/Download revocation re-checks
        self::assertSame("'=cmd|'/C calc'!A0", ImportExportService::sanitizeCsvCell("=cmd|'/C calc'!A0"));
        self::assertSame("'+1+1", ImportExportService::sanitizeCsvCell('+1+1'));
        self::assertSame("'-2+3", ImportExportService::sanitizeCsvCell('-2+3'));
        self::assertSame("'@SUM(1+1)", ImportExportService::sanitizeCsvCell('@SUM(1+1)'));

        $this->db->table('customers')->where('id', '=', 'c-1')->update(['name' => '=HYPERLINK("http://evil")']);
        $exporter = new ImportExportService;
        $job = $exporter->executeExport(
            fn (): RequestContext => $adminCtx,
            $this->persistence,
            $this->policy,
            'customers',
            ['id', 'name', 'email', 'tax_id'],
        );
        self::assertStringContainsString("'=HYPERLINK", $job['csv']);

        // Revoke u-viewer's export permission -> execution & download both fail
        try {
            $exporter->executeExport(fn (): RequestContext => $viewerCtx, $this->persistence, $this->policy, 'customers', ['id']);
            self::fail('Expected FORBIDDEN for viewer export.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }
        try {
            $exporter->authorizeDownload($viewerCtx, $this->policy, 'customers', 'u-admin', 't-acme');
            self::fail('Expected FORBIDDEN on revoked/foreign download.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }

        // Cyclic plugin dependency rejected cleanly
        $cyclic = (new ExtensionHookRegistry)
            ->registerPlugin('a', dependencies: ['b'])
            ->registerPlugin('b', dependencies: ['a']);
        try {
            $cyclic->resolvedOrder();
            self::fail('Expected cyclic plugin dependency error.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::VALIDATION_FAILED, $e->errorCode);
        }
    }
}
