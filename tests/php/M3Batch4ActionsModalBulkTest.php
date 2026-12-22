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
use PanelSuite\Core\Protocol\ActionCancelException;
use PanelSuite\Core\Protocol\ActionHaltException;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\ActionDefinition;
use PanelSuite\Core\Schema\ColumnDefinition;
use PanelSuite\Core\Schema\FieldDefinition;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseStateStore;
use PHPUnit\Framework\TestCase;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';

final class M3Batch4ActionsModalBulkTest extends TestCase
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

    public function test_scn11_bulk_order_approve_partial_failure_and_per_record_auth(): void
    {
        $orders = new ResourceDefinition(
            slug: 'orders',
            label: 'Order',
            pluralLabel: 'Orders',
            table: 'orders',
            fields: [new FieldDefinition(name: 'status', label: 'Status', type: 'text')],
            columns: [new ColumnDefinition(name: 'order_number', label: 'Order #'), new ColumnDefinition(name: 'status', label: 'Status')],
            bulkActions: [
                new ActionDefinition(
                    name: 'approve',
                    label: 'Approve',
                    ability: 'approve',
                    requiresConfirmation: true,
                    successTitle: 'Approved',
                    handler: static function (array $data, mixed $meta): array {
                        /** @var PersistencePort $p */
                        $p = $meta['persistence'];
                        /** @var RequestContext $ctx */
                        $ctx = $meta['ctx'];
                        $rec = $meta['record'];
                        $p->updateRecordOptimistic($ctx, 'orders', (string) $rec['id'], (int) $rec['version'], ['status' => 'approved']);

                        return ['approved' => $rec['id']];
                    },
                ),
            ],
        );

        $dispatcher = new PanelDispatcher(
            panel: new PanelDefinition(id: 'admin', brandName: 'Acme', resources: ['orders' => $orders]),
            persistence: $this->persistence,
            stateStore: $this->stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
        );

        $mgrCtx = new RequestContext(
            correlationId: 'corr-scn11',
            panelId: 'admin',
            principal: new Principal('u-manager', 'panel', 'users', ['manager']),
            sessionId: 'sess-11',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        $boot = $dispatcher->bootstrap($mgrCtx, 'orders.list', requestedInstanceId: 'inst-scn11-acme-mgr');

        // Select o-1 (t-acme) and o-2 (t-beta)
        $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-sel',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn11-acme-mgr',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'table.select',
            'target_id' => 'orders/table',
            'payload' => ['selected_ids' => ['o-1', 'o-2']],
        ]);

        // Bulk approve -> o-1 succeeds & deselected, o-2 out-of-scope denied & untouched
        $bulkRes = $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn11-1',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn11-acme-mgr',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 2,
            'operation' => 'action.call',
            'target_id' => 'orders/table/bulk/approve',
            'idempotency_key' => 'idem-scn11-bulk-1',
            'payload' => ['selected_ids' => ['o-1', 'o-2']],
        ]);

        $toast = $bulkRes['effects'][0]['payload'];
        self::assertSame('Approved 1 of 2 selected records', $toast['title']);
        self::assertSame(['o-1'], $toast['succeeded_ids']);
        self::assertSame(['o-2'], $toast['denied_ids']);

        // o-1 updated in DB (version 1 -> 2); o-2 in t-beta completely untouched (remains approved v1)
        $o1 = (array) $this->db->table('orders')->where('id', '=', 'o-1')->first();
        $o2 = (array) $this->db->table('orders')->where('id', '=', 'o-2')->first();
        self::assertSame('approved', $o1['status']);
        self::assertSame(2, (int) $o1['version']);
        self::assertSame('approved', $o2['status']);
        self::assertSame(1, (int) $o2['version']);

        // Remaining selected_ids after completion drops succeeded o-1
        $resync = $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn11-resync',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn11-acme-mgr',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 3,
            'operation' => 'resync',
            'target_id' => 'orders/table',
            'payload' => [],
        ]);
        self::assertSame(['o-2'], $resync['snapshot']['table']['selected_ids']);
    }

    public function test_action_mount_wizard_nested_modal_stack_halt_cancel_and_url_guard(): void
    {
        $orders = new ResourceDefinition(
            slug: 'orders',
            label: 'Order',
            pluralLabel: 'Orders',
            table: 'orders',
            fields: [new FieldDefinition(name: 'status', label: 'Status', type: 'text')],
            columns: [new ColumnDefinition(name: 'order_number', label: 'Order #')],
            actions: [
                new ActionDefinition(
                    name: 'fulfill_wizard',
                    label: 'Fulfill Order',
                    ability: 'update',
                    modalType: 'wizard',
                    allowUrlMount: false,
                    steps: [
                        ['id' => 'carrier', 'label' => 'Carrier', 'fields' => [new FieldDefinition(name: 'carrier', label: 'Carrier', type: 'text', required: true)]],
                        ['id' => 'confirm', 'label' => 'Confirm', 'fields' => [new FieldDefinition(name: 'tracking', label: 'Tracking', type: 'text', required: true)]],
                    ],
                    mountUsing: static fn (array $data, ?array $rec): array => array_merge($data, ['prefilled_order' => $rec['order_number'] ?? '']),
                    handler: static function (array $data): array {
                        if (($data['carrier'] ?? '') === 'HALT_ME') {
                            throw new ActionHaltException('Carrier temporarily suspended', ['data.carrier' => ['Suspended']]);
                        }
                        if (($data['carrier'] ?? '') === 'CANCEL_ME') {
                            throw new ActionCancelException('Cancelled mid-flight');
                        }

                        return ['tracking' => $data['tracking'] ?? ''];
                    },
                ),
                new ActionDefinition(
                    name: 'child_note',
                    label: 'Add Note',
                    ability: 'update',
                    modalType: 'slide-over',
                ),
            ],
        );

        $dispatcher = new PanelDispatcher(
            panel: new PanelDefinition(id: 'admin', brandName: 'Acme', resources: ['orders' => $orders]),
            persistence: $this->persistence,
            stateStore: $this->stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
        );
        $mgrCtx = new RequestContext(
            correlationId: 'corr-modal',
            panelId: 'admin',
            principal: new Principal('u-manager', 'panel', 'users', ['manager']),
            sessionId: 'sess-modal',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        $boot = $dispatcher->bootstrap($mgrCtx, 'orders.edit', recordId: 'o-1');
        $iid = $boot['instance_id'];

        // URL mount rejected cleanly when allowUrlMount=false
        try {
            $dispatcher->dispatch($mgrCtx, [
                'protocol_version' => '1.0.0',
                'request_id' => 'req-url-deny',
                'panel_id' => 'admin',
                'instance_id' => $iid,
                'schema_definition_version' => '1.0.0',
                'base_revision' => 1,
                'operation' => 'action.mount',
                'target_id' => 'page/actions/fulfill_wizard',
                'payload' => ['mounted_from_url' => true],
            ]);
            self::fail('Expected FORBIDDEN on non-url-mountable action.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::FORBIDDEN, $e->errorCode);
        }

        // Mount parent wizard modal
        $m1 = $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-m1',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'action.mount',
            'target_id' => 'page/actions/fulfill_wizard',
            'payload' => [],
        ]);
        self::assertSame('modal.open', $m1['effects'][0]['type']);
        self::assertSame('wizard', $m1['effects'][0]['payload']['modal_type']);

        // Mount stacked child slide-over modal
        $m2 = $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-m2',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 2,
            'operation' => 'action.mount',
            'target_id' => 'modal/actions/child_note',
            'payload' => [],
        ]);
        self::assertSame('slide-over', $m2['effects'][0]['payload']['modal_type']);

        // Cancel child modal pops stack leaving parent wizard intact
        $cChild = $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-cchild',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 3,
            'operation' => 'action.cancel',
            'target_id' => 'modal/actions/child_note',
            'payload' => [],
        ]);
        self::assertSame('modal.close', $cChild['effects'][0]['type']);

        // Step validation blocks empty carrier on step 0
        $stepFail = $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-step-fail',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 4,
            'operation' => 'action.step',
            'target_id' => 'page/actions/fulfill_wizard',
            'payload' => ['direction' => 'next', 'data' => []],
        ]);
        self::assertArrayHasKey('data.carrier', $stepFail['validation_errors']);

        // Valid step advances to step 1
        $stepOk = $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-step-ok',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 4,
            'operation' => 'action.step',
            'target_id' => 'page/actions/fulfill_wizard',
            'payload' => ['direction' => 'next', 'data' => ['carrier' => 'UPS']],
        ]);
        self::assertSame(5, $stepOk['revision']);

        // ActionHaltException leaves modal open with warning/error
        $haltRes = $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-halt',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 5,
            'operation' => 'action.call',
            'target_id' => 'page/actions/fulfill_wizard',
            'idempotency_key' => 'idem-halt-1',
            'payload' => ['data' => ['carrier' => 'HALT_ME', 'tracking' => '1Z999']],
        ]);
        self::assertArrayHasKey('data.carrier', $haltRes['validation_errors']);

        // Final valid submit closes modal and emits toast
        $okCall = $dispatcher->dispatch($mgrCtx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-ok-call',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 5,
            'operation' => 'action.call',
            'target_id' => 'page/actions/fulfill_wizard',
            'idempotency_key' => 'idem-ok-wizard-1',
            'payload' => ['data' => ['carrier' => 'UPS', 'tracking' => '1Z999']],
        ]);
        self::assertSame('modal.close', $okCall['effects'][0]['type']);
        self::assertSame('Fulfill Order completed', $okCall['effects'][1]['payload']['title']);
    }
}
