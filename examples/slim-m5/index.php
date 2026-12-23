<?php

declare(strict_types=1);

use App\PanelSuite\ReferenceDomainPanelFactory;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\SystemClock;
use PanelSuite\Slim\SlimAppFactory;

$repoRoot = dirname(__DIR__, 2);
require_once $repoRoot . '/vendor/autoload.php';
require_once $repoRoot . '/examples/laravel-react-m1/app/PanelSuite/ReferenceDomainPanelFactory.php';

$dbPath = getenv('PANEL_SUITE_DB') ?: (sys_get_temp_dir() . '/ps-m5-slim-' . getmypid() . '.sqlite');
$basePath = getenv('PANEL_SUITE_BASE_PATH') ?: '/admin-proxy';
$mode = getenv('PANEL_SUITE_MODE') === 'react' ? 'react' : 'html';
$storageDir = getenv('PANEL_SUITE_STORAGE_DIR') ?: (sys_get_temp_dir() . '/ps-m5-slim-storage-' . getmypid());
$clock = getenv('PANEL_SUITE_FIXED_CLOCK') === '1' ? new FixedClock('2026-12-22T12:00:00Z') : new SystemClock;

$built = SlimAppFactory::create(
    panel: ReferenceDomainPanelFactory::panelDefinition(),
    repoRoot: $repoRoot,
    dbPath: $dbPath,
    basePath: $basePath,
    mode: $mode,
    storageRoot: $storageDir,
    clock: $clock,
);

$built['app']->run();
