<?php

declare(strict_types=1);

/**
 * M3 Initial Performance Baseline on Ratified 100k-Record Indexed Conformance Fixture.
 * Measures p50/p95/p99 latency, DB queries per operation, and peak RSS memory.
 */

use App\PanelSuite\DemoPanelFactory;
use App\PanelSuite\SchemaBootstrapper;
use Illuminate\Database\Capsule\Manager as Capsule;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseStateStore;

$repoRoot = dirname(__DIR__, 2);
require_once $repoRoot . '/vendor/autoload.php';
require_once $repoRoot . '/examples/laravel-react-m1/app/PanelSuite/DemoPanelFactory.php';
require_once $repoRoot . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';

$tmpDir = sys_get_temp_dir() . '/ps-m3-bench-' . bin2hex(random_bytes(4));
mkdir($tmpDir, 0770, true);
$dbPath = $tmpDir . '/bench_100k.sqlite';

try {
    touch($dbPath);
    $capsule = new Capsule;
    $capsule->addConnection([
        'driver' => 'sqlite',
        'database' => $dbPath,
        'prefix' => '',
        'foreign_key_constraints' => true,
    ]);
    $db = $capsule->getConnection();
    SchemaBootstrapper::migrateAndSeed($db, $repoRoot);

    $pdo = $db->getPdo();
    $pdo->exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
    $pdo->exec('CREATE INDEX IF NOT EXISTS idx_cust_tenant_name ON customers(tenant_id, deleted_at, name, id);');
    $pdo->exec('CREATE INDEX IF NOT EXISTS idx_cust_tenant_email ON customers(tenant_id, email);');

    // Seed 100,000 customer rows split 50k t-acme / 50k t-beta
    $seedStart = hrtime(true);
    $pdo->beginTransaction();
    $stmt = $pdo->prepare(
        'INSERT INTO customers (id, tenant_id, name, email, country_code, tax_id, credit_limit, notes, is_active, version, deleted_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, NULL, ?)',
    );
    for ($i = 1; $i <= 100_000; $i++) {
        $tid = ($i % 2 === 0) ? 't-acme' : 't-beta';
        $stmt->execute([
            "cust-b-{$i}",
            $tid,
            sprintf('Benchmark Customer %06d', $i),
            "bench{$i}@example.test",
            ($i % 3 === 0) ? 'CA' : 'US',
            sprintf('TAX-%06d', $i),
            '1250.0000',
            'Indexed baseline fixture',
            '2026-12-22T12:00:00Z',
        ]);
    }
    $pdo->commit();
    $seedMs = (hrtime(true) - $seedStart) / 1e6;

    $dispatcher = new PanelDispatcher(
        panel: DemoPanelFactory::panelDefinition(),
        persistence: new EloquentPersistenceAdapter($db),
        stateStore: new DatabaseStateStore($db),
        idempotency: new DatabaseIdempotencyLedger($db),
        policy: new MembershipPolicy($db),
    );
    $ctx = new RequestContext(
        correlationId: 'bench-100k',
        panelId: 'admin',
        principal: new Principal('u-admin', 'panel', 'users', ['admin']),
        sessionId: 'sess-bench',
        tenant: new TenantContext('t-acme', 'acme-corp', 'Acme Corp'),
        clock: new FixedClock('2026-12-22T12:00:00Z'),
    );

    $measure = static function (string $label, int $iterations, callable $fn) use ($db): array {
        // Warmup 5 iterations
        for ($w = 0; $w < 5; $w++) {
            $fn($w);
        }
        $timings = [];
        $queries = [];
        for ($i = 0; $i < $iterations; $i++) {
            $db->flushQueryLog();
            $db->enableQueryLog();
            $t0 = hrtime(true);
            $fn($i + 100);
            $timings[] = (hrtime(true) - $t0) / 1e6;
            $queries[] = count($db->getQueryLog());
            $db->disableQueryLog();
        }
        sort($timings);
        $cnt = count($timings);
        $p50 = $timings[(int) floor(0.50 * ($cnt - 1))];
        $p95 = $timings[(int) floor(0.95 * ($cnt - 1))];
        $p99 = $timings[(int) floor(0.99 * ($cnt - 1))];
        $maxQ = max($queries);

        echo sprintf(
            "%-32s | p50: %6.2f ms | p95: %6.2f ms | p99: %6.2f ms | DB queries/req: %d\n",
            $label,
            $p50,
            $p95,
            $p99,
            $maxQ,
        );

        return ['p50' => $p50, 'p95' => $p95, 'p99' => $p99, 'queries' => $maxQ];
    };

    echo sprintf("Seeded 100,000 indexed customers in %.1f ms (Total DB rows: %d)\n", $seedMs, $db->table('customers')->count());

    $listBoot = $dispatcher->bootstrap($ctx, 'customers.list');
    $listRev = $listBoot['revision'];
    $measure('table.query (100k sort+search)', 50, static function (int $i) use ($dispatcher, $ctx, $listBoot, &$listRev): void {
        $needle = sprintf('Benchmark Customer %06d', (($i * 197) % 50000) * 2);
        $res = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0', 'request_id' => "b-tq-{$i}", 'panel_id' => 'admin',
            'instance_id' => $listBoot['instance_id'], 'schema_definition_version' => '1.0.0',
            'base_revision' => $listRev, 'operation' => 'table.query', 'target_id' => 'customers/table',
            'payload' => ['search' => $needle, 'sort' => 'name', 'direction' => 'asc', 'page' => 1, 'per_page' => 15],
        ]);
        $listRev = $res['revision'];
    });

    $measure('bootstrap customers.edit', 50, static function (int $i) use ($dispatcher, $ctx): void {
        $dispatcher->bootstrap($ctx, 'customers.edit', recordId: 'cust-b-50000');
    });

    $editBoot = $dispatcher->bootstrap($ctx, 'customers.edit', recordId: 'cust-b-50000');
    $editRev = $editBoot['revision'];
    $measure('field.update live reactive', 50, static function (int $i) use ($dispatcher, $ctx, $editBoot, &$editRev): void {
        $res = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0', 'request_id' => "b-fu-{$i}", 'panel_id' => 'admin',
            'instance_id' => $editBoot['instance_id'], 'schema_definition_version' => '1.0.0',
            'base_revision' => $editRev, 'operation' => 'field.update', 'target_id' => 'form/country_code',
            'payload' => ['value' => ($i % 2 === 0) ? 'CA' : 'US'],
        ]);
        $editRev = $res['revision'];
    });

    $measure('action.call optimistic save', 50, static function (int $i) use ($dispatcher, $ctx, $editBoot, &$editRev): void {
        $res = $dispatcher->dispatch($ctx, [
            'protocol_version' => '1.0.0', 'request_id' => "b-sv-{$i}", 'panel_id' => 'admin',
            'instance_id' => $editBoot['instance_id'], 'schema_definition_version' => '1.0.0',
            'base_revision' => $editRev, 'operation' => 'action.call', 'target_id' => 'page/actions/save',
            'idempotency_key' => "idem-bench-save-{$i}",
            'payload' => ['data' => ['name' => "Updated Bench {$i}"]],
        ]);
        $editRev = $res['revision'];
    });

    echo sprintf("Peak RSS Memory: %.2f MiB\n", memory_get_peak_usage(true) / 1048576);
} finally {
    foreach (glob($tmpDir . '/*') ?: [] as $f) {
        @unlink($f);
    }
    @rmdir($tmpDir);
}
