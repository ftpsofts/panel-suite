<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use App\PanelSuite\SchemaBootstrapper;
use Illuminate\Database\Capsule\Manager as Capsule;
use Illuminate\Database\ConnectionInterface;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\LockLease;
use PanelSuite\Core\Contracts\LockPort;
use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TableQuery;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\ErrorCode;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\ColumnDefinition;
use PanelSuite\Core\Schema\FieldDefinition;
use PanelSuite\Core\Schema\Get;
use PanelSuite\Core\Schema\LayoutContainer;
use PanelSuite\Core\Schema\MutationJournal;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Core\Schema\RichTextProcessor;
use PanelSuite\Core\Schema\Set;
use PanelSuite\Core\Storage\UploadLifecycleService;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Laravel\Storage\LocalStorageAdapter;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseStateStore;
use PHPUnit\Framework\TestCase;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';

final class M3Batch2SchemaRepeaterUploadTest extends TestCase
{
    private ConnectionInterface $db;
    private FixedClock $clock;
    private EloquentPersistenceAdapter $persistence;
    private DatabaseStateStore $stateStore;
    private DatabaseIdempotencyLedger $idempotency;
    private MembershipPolicy $policy;
    private string $tempStorageDir;
    private LocalStorageAdapter $storage;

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

        $this->tempStorageDir = sys_get_temp_dir() . '/ps-m3-b2-' . bin2hex(random_bytes(4));
        $this->storage = new LocalStorageAdapter(
            $this->tempStorageDir . '/quarantine',
            $this->tempStorageDir . '/durable',
        );
    }

    protected function tearDown(): void
    {
        if (is_dir($this->tempStorageDir)) {
            $it = new \RecursiveIteratorIterator(
                new \RecursiveDirectoryIterator($this->tempStorageDir, \FilesystemIterator::SKIP_DOTS),
                \RecursiveIteratorIterator::CHILD_FIRST,
            );
            foreach ($it as $item) {
                $item->isDir() ? @rmdir($item->getPathname()) : @unlink($item->getPathname());
            }
            @rmdir($this->tempStorageDir);
        }
        parent::tearDown();
    }

    public function test_scn08_three_level_nested_repeater_and_ancestor_mutation(): void
    {
        $ordersResource = new ResourceDefinition(
            slug: 'orders',
            label: 'Order',
            pluralLabel: 'Orders',
            table: 'orders',
            fields: [
                new FieldDefinition(name: 'order_number', label: 'Order #', type: 'text', required: true),
                new FieldDefinition(name: 'total_amount', label: 'Total', type: 'decimal', writable: false, readonly: true, formatKind: 'currency'),
                new FieldDefinition(
                    name: 'rich_notes_ast',
                    label: 'Rich Notes',
                    type: 'richtext',
                ),
                new FieldDefinition(
                    name: 'order_items',
                    label: 'Line Items',
                    type: 'repeater',
                    dehydrated: false,
                    schema: [
                        new FieldDefinition(name: 'product_id', label: 'Product', type: 'text', default: 'p-1'),
                        new FieldDefinition(name: 'quantity', label: 'Qty', type: 'decimal', default: '1'),
                        new FieldDefinition(name: 'unit_price', label: 'Unit Price', type: 'decimal', default: '19.5000'),
                        new FieldDefinition(
                            name: 'variants',
                            label: 'Variants',
                            type: 'repeater',
                            schema: [
                                new FieldDefinition(name: 'attribute_key', label: 'Key', type: 'text', default: 'color'),
                                new FieldDefinition(name: 'attribute_value', label: 'Value', type: 'text', default: 'black'),
                                new FieldDefinition(
                                    name: 'tags',
                                    label: 'Sub-tags',
                                    type: 'repeater',
                                    schema: [
                                        new FieldDefinition(name: 'label', label: 'Label', type: 'text', default: 'priority'),
                                    ],
                                ),
                            ],
                        ),
                    ],
                    ancestorMutate: static function (array $form, mixed $journal): array {
                        $sum = 0.0;
                        foreach (($form['order_items'] ?? []) as $itemKey => $item) {
                            if ($journal instanceof MutationJournal && $journal->isRemoved('form/order_items#' . $itemKey)) {
                                continue;
                            }
                            $qty = (float) ($item['quantity'] ?? 0);
                            $price = (float) ($item['unit_price'] ?? 0);
                            $sum += $qty * $price;
                        }
                        $form['total_amount'] = number_format($sum, 4, '.', '');

                        return $form;
                    },
                ),
            ],
            columns: [new ColumnDefinition(name: 'order_number', label: 'Order #')],
            hydrateRecord: static function (array $record, RequestContext $ctx, PersistencePort $p): array {
                $itemsPage = $p->queryRecords($ctx, 'order_items', new TableQuery(perPage: 100));
                $variantsPage = $p->queryRecords($ctx, 'variants', new TableQuery(perPage: 100));
                $variantsByItem = [];
                foreach ($variantsPage->rows as $v) {
                    $variantsByItem[(string) $v['order_item_id']][(string) $v['id']] = array_merge($v, ['tags' => []]);
                }
                $keyedItems = [];
                foreach ($itemsPage->rows as $it) {
                    if ((string) $it['order_id'] !== (string) $record['id']) {
                        continue;
                    }
                    $itId = (string) $it['id'];
                    $it['variants'] = $variantsByItem[$itId] ?? [];
                    $keyedItems[$itId] = $it;
                }
                $record['order_items'] = $keyedItems;

                return $record;
            },
        );

        $panel = new PanelDefinition(id: 'admin', brandName: 'Acme', resources: ['orders' => $ordersResource]);
        $dispatcher = new PanelDispatcher(
            panel: $panel,
            persistence: $this->persistence,
            stateStore: $this->stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
            storage: $this->storage,
        );

        $ctx = new RequestContext(
            correlationId: 'corr-scn08',
            panelId: 'admin',
            principal: new Principal('u-manager', 'panel', 'users', ['manager']),
            sessionId: 'sess-8',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        $boot = $dispatcher->bootstrap($ctx, 'orders.edit', recordId: 'o-1', requestedInstanceId: 'inst-scn08-acme-mgr');
        $iid = $boot['instance_id'];

        // Step 1: reorder variants on oi-1 -> v-2, v-1 preserving opaque IDs
        $r1 = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn08-1',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'repeater.reorder',
            'target_id' => 'form/order_items#oi-1/variants',
            'payload' => ['ordered_keys' => ['v-2', 'v-1']],
        ]);
        self::assertSame(2, $r1['revision']);

        // Step 2: add new variant to oi-1 and update 3rd-level nested repeater tag inside v-2
        $r2 = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn08-2',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 2,
            'operation' => 'repeater.add',
            'target_id' => 'form/order_items#oi-1/variants',
            'payload' => [],
        ]);
        self::assertSame(3, $r2['revision']);

        $r3rdLevel = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn08-3rd',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 3,
            'operation' => 'repeater.add',
            'target_id' => 'form/order_items#oi-1/variants#v-2/tags',
            'payload' => ['defaults' => ['label' => 'fragile']],
        ]);
        self::assertSame(4, $r3rdLevel['revision']);

        // Step 3: delete oi-2 -> MutationJournal prunes oi-2 & ancestor total_amount becomes $99.98
        $r3 = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn08-3',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 4,
            'operation' => 'repeater.delete',
            'target_id' => 'form/order_items',
            'payload' => ['item_id' => 'oi-2'],
        ]);
        self::assertSame(5, $r3['revision']);

        $resync = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn08-resync',
            'panel_id' => 'admin',
            'instance_id' => $iid,
            'schema_definition_version' => '1.0.0',
            'base_revision' => 5,
            'operation' => 'resync',
            'target_id' => 'form',
            'payload' => [],
        ]);
        $fields = $resync['snapshot']['fields'];
        self::assertSame('99.9800', $fields['form/total_amount']);
        self::assertArrayNotHasKey('oi-2', $fields['form/order_items']);
        self::assertSame(['v-2', 'v-1'], array_slice(array_keys($fields['form/order_items']['oi-1']['variants']), 0, 2));
        self::assertCount(1, $fields['form/order_items']['oi-1']['variants']['v-2']['tags']);

        // Deleted item rejects late field.update cleanly
        try {
            $dispatcher->dispatch($ctx, [
                'protocol_version' => '1.0.0',
                'request_id' => 'req-scn08-dead-item',
                'panel_id' => 'admin',
                'instance_id' => $iid,
                'schema_definition_version' => '1.0.0',
                'base_revision' => 5,
                'operation' => 'field.update',
                'target_id' => 'form/order_items#oi-2/quantity',
                'payload' => ['value' => '10'],
            ]);
            self::fail('Expected NOT_FOUND for deleted repeater item.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::NOT_FOUND, $e->errorCode);
        }
    }

    public function test_layout_disabled_required_dehydrated_builder_and_cascade_cycle_guard(): void
    {
        $cust = new ResourceDefinition(
            slug: 'customers',
            label: 'Customer',
            pluralLabel: 'Customers',
            table: 'customers',
            fields: [
                new FieldDefinition(name: 'name', label: 'Name', type: 'text', required: true),
                new FieldDefinition(name: 'email', label: 'Email', type: 'email', required: true),
                new FieldDefinition(
                    name: 'country_code',
                    label: 'Country',
                    type: 'text',
                    required: true,
                    default: 'US',
                    live: true,
                    afterStateUpdated: static function (mixed $v, Get $g, Set $s): void {
                        // Infinite cycle when set with triggerHooks=true
                        $s('notes', 'step-' . (string) $v, shouldCallUpdatedHooks: true);
                    },
                ),
                new FieldDefinition(
                    name: 'notes',
                    label: 'Notes',
                    type: 'text',
                    live: true,
                    afterStateUpdated: static function (mixed $v, Get $g, Set $s): void {
                        $s('country_code', 'US', shouldCallUpdatedHooks: true);
                    },
                ),
                new FieldDefinition(
                    name: 'tax_id',
                    label: 'Tax ID',
                    type: 'text',
                    disabledWhenAst: ['op' => 'eq', 'field' => 'country_code', 'value' => 'XX'],
                    requiredWhenAst: ['op' => 'eq', 'field' => 'country_code', 'value' => 'DE'],
                ),
                new FieldDefinition(
                    name: 'ephemeral_flag',
                    label: 'Confirm',
                    type: 'checkbox',
                    dehydrated: false,
                ),
                new FieldDefinition(
                    name: 'content_blocks',
                    label: 'Content',
                    type: 'builder',
                    dehydrated: false,
                    blocks: [
                        'heading' => [new FieldDefinition(name: 'text', label: 'Text', type: 'text')],
                    ],
                ),
            ],
            columns: [new ColumnDefinition(name: 'name', label: 'Name')],
            layout: [
                new LayoutContainer(
                    id: 'main-tabs',
                    kind: 'tabs',
                    label: 'Customer Details',
                    children: [
                        new LayoutContainer(id: 'tab-general', kind: 'tab', label: 'General', columns: 2),
                        new LayoutContainer(id: 'wiz-step-1', kind: 'wizard', label: 'Onboarding'),
                    ],
                ),
            ],
        );

        $panel = new PanelDefinition(id: 'admin', brandName: 'Acme', resources: ['customers' => $cust]);
        $dispatcher = new PanelDispatcher(
            panel: $panel,
            persistence: $this->persistence,
            stateStore: $this->stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
        );
        $ctx = new RequestContext(
            correlationId: 'corr-b2-layout',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 'sess-b2',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        $boot = $dispatcher->bootstrap($ctx, 'customers.create');
        self::assertSame('tabs', $boot['snapshot']['layout'][0]['kind']);

        // Cascade cycle guard rejects loop cleanly without mutating state
        try {
            $dispatcher->dispatch($ctx, [
                'protocol_version' => '1.0.0',
                'request_id' => 'req-cycle',
                'panel_id' => 'admin',
                'instance_id' => $boot['instance_id'],
                'schema_definition_version' => '1.0.0',
                'base_revision' => 1,
                'operation' => 'field.update',
                'target_id' => 'form/country_code',
                'payload' => ['value' => 'CA'],
            ]);
            self::fail('Expected cycle guard failure.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::VALIDATION_FAILED, $e->errorCode);
        }

        // requiredWhenAst + invalid builder block validation
        $res = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-val',
            'panel_id' => 'admin',
            'instance_id' => $boot['instance_id'],
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'action.call',
            'target_id' => 'page/actions/create',
            'idempotency_key' => 'idem-b2-val-1',
            'payload' => [
                'data' => [
                    'name' => 'Test User',
                    'email' => 'test-b2@example.test',
                    'country_code' => 'DE',
                    'content_blocks' => [['type' => 'evil_block']],
                ],
            ],
        ]);
        self::assertArrayHasKey('data.tax_id', $res['validation_errors']);
        self::assertArrayHasKey('data.content_blocks.0', $res['validation_errors']);
    }

    public function test_scn14_flt01_flt02_upload_quarantine_scanner_outage_gc_and_richtext(): void
    {
        $ordersResource = new ResourceDefinition(
            slug: 'orders',
            label: 'Order',
            pluralLabel: 'Orders',
            table: 'orders',
            fields: [
                new FieldDefinition(name: 'rich_notes_ast', label: 'Rich Notes', type: 'richtext'),
            ],
            columns: [new ColumnDefinition(name: 'order_number', label: 'Order #')],
        );
        $panel = new PanelDefinition(id: 'admin', brandName: 'Acme', resources: ['orders' => $ordersResource]);

        $activeLocks = [];
        $lock = new class($activeLocks) implements LockPort {
            public function __construct(public array &$locks) {}

            public function acquire(string $resourceKey, string $ownerToken, int $ttlMs = 30000): ?LockLease
            {
                if (isset($this->locks[$resourceKey])) {
                    return null;
                }
                $this->locks[$resourceKey] = true;

                return new LockLease($resourceKey, $ownerToken, 1, $ttlMs);
            }

            public function release(string $resourceKey, string $ownerToken): bool
            {
                unset($this->locks[$resourceKey]);

                return true;
            }

            public function healthCheck(): bool
            {
                return true;
            }
        };

        $uploadService = new UploadLifecycleService($this->persistence, $this->storage, $this->idempotency, $lock);
        $dispatcher = new PanelDispatcher(
            panel: $panel,
            persistence: $this->persistence,
            stateStore: $this->stateStore,
            idempotency: $this->idempotency,
            policy: $this->policy,
            storage: $this->storage,
            lock: $lock,
            uploadService: $uploadService,
        );

        $ctx = new RequestContext(
            correlationId: 'corr-scn14',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 'sess-14',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: $this->clock,
        );

        // SCN-14 Step 1: Grant ignores traversal filename
        $boot = $dispatcher->bootstrap($ctx, 'orders.edit', recordId: 'o-1', requestedInstanceId: 'inst-scn14-acme-adm');
        $grantRes = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn14-1',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn14-acme-adm',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 1,
            'operation' => 'upload.grant',
            'target_id' => 'form/rich_notes_ast',
            'idempotency_key' => 'idem-scn14-grant-1',
            'payload' => ['filename' => '../../evil.svg', 'declared_size' => 512, 'declared_mime' => 'image/png'],
        ]);
        $grant = $grantRes['effects'][0]['payload']['grant'];
        self::assertStringNotContainsString('..', $grant['object_key']);
        self::assertSame('initiated', $grant['state']);

        // SCN-14 Step 2: RichText AST rejects cross-tenant att-2
        $rtRes = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0',
            'request_id' => 'req-scn14-2',
            'panel_id' => 'admin',
            'instance_id' => 'inst-scn14-acme-adm',
            'schema_definition_version' => '1.0.0',
            'base_revision' => 2,
            'operation' => 'action.call',
            'target_id' => 'page/actions/save',
            'idempotency_key' => 'idem-scn14-save-1',
            'payload' => [
                'data' => [
                    'rich_notes_ast' => [
                        'type' => 'doc',
                        'content' => [
                            ['type' => 'paragraph', 'content' => [['type' => 'text', 'text' => 'hi', 'marks' => [['type' => 'link', 'attrs' => ['href' => 'https://example.test']]]]]],
                            ['type' => 'attachmentImage', 'attrs' => ['attachment_id' => 'att-2']],
                        ],
                    ],
                ],
            ],
        ]);
        self::assertSame(['Referenced attachment is unauthorized.'], $rtRes['validation_errors']['data.rich_notes_ast']);

        // Unsafe javascript: URL in RichText AST is also rejected
        self::assertFalse(RichTextProcessor::isSafeHref('javascript:alert(1)'));
        self::assertTrue(RichTextProcessor::isSafeHref('https://example.test/doc'));

        // FLT-02: Zip-bomb rejected 422
        $bombGrant = $uploadService->initiateGrant($ctx, 'bomb.png', 1024, 'image/png');
        try {
            $uploadService->uploadToQuarantine($ctx, $bombGrant['id'], "PK\x03\x04fake-zip-bomb");
            self::fail('Expected zip bomb validation rejection.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::VALIDATION_FAILED, $e->errorCode);
        }

        // FLT-02: Valid PNG during AV scanner outage returns 503 and stays in quarantine
        $validGrant = $uploadService->initiateGrant($ctx, 'ok.png', 16, 'image/png');
        $uploadService->uploadToQuarantine($ctx, $validGrant['id'], "\x89PNG\r\n\x1a\n12345678");
        $uploadService->setScannerAvailable(false);
        try {
            $uploadService->finalize($ctx, $validGrant['id'], 'idem-flt02-scan', 'orders', 'o-1');
            self::fail('Expected SERVICE_UNAVAILABLE during scanner outage.');
        } catch (ProtocolException $e) {
            self::assertSame(ErrorCode::SERVICE_UNAVAILABLE, $e->errorCode);
        }
        $uploadService->setScannerAvailable(true);

        // FLT-01: Finalize commits, crashes before response; GC skips attached record; retry replays idempotently
        $crashCaught = false;
        try {
            $uploadService->finalize(
                $ctx,
                $validGrant['id'],
                'idem-flt01-fin',
                'orders',
                'o-1',
                fencingToken: 2,
                afterDbCommitFault: static function (): void {
                    throw new \RuntimeException('SIMULATED_WORKER_CRASH');
                },
            );
        } catch (\RuntimeException $e) {
            $crashCaught = $e->getMessage() === 'SIMULATED_WORKER_CRASH';
        }
        self::assertTrue($crashCaught);

        // Concurrent GC run after expiry clock must still skip attached record
        $expiredCtx = new RequestContext(
            correlationId: 'corr-gc',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 'sess-gc',
            tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
            clock: new FixedClock('2026-12-23T12:00:00Z'),
        );
        $swept = $uploadService->sweepExpiredQuarantine($expiredCtx, [$validGrant, $bombGrant]);
        self::assertNotContains($validGrant['id'], $swept);

        $replayed = $uploadService->finalize($ctx, $validGrant['id'], 'idem-flt01-fin', 'orders', 'o-1');
        self::assertSame('attached', $replayed['state']);
        self::assertTrue($this->storage->existsDurable($replayed['object_key']));
    }
}
