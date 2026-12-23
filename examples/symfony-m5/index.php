<?php

declare(strict_types=1);

use App\SymfonyM5\SymfonyM5Kernel;
use PanelSuite\Core\Contracts\FixedClock;
use PanelSuite\Core\Contracts\SystemClock;
use Symfony\Component\HttpFoundation\Request;

$repoRoot = dirname(__DIR__, 2);
require_once $repoRoot . '/vendor/autoload.php';
require_once __DIR__ . '/SymfonyM5Kernel.php';

$dbPath = getenv('PANEL_SUITE_DB') ?: (sys_get_temp_dir() . '/ps-m5-symfony-' . getmypid() . '.sqlite');
$basePath = getenv('PANEL_SUITE_BASE_PATH') ?: '/admin-proxy';
$mode = getenv('PANEL_SUITE_MODE') === 'react' ? 'react' : 'html';
$storageDir = getenv('PANEL_SUITE_STORAGE_DIR') ?: (sys_get_temp_dir() . '/ps-m5-sf-storage-' . getmypid());
$clock = getenv('PANEL_SUITE_FIXED_CLOCK') === '1' ? new FixedClock('2026-12-22T12:00:00Z') : new SystemClock;

$kernel = new SymfonyM5Kernel(
    environment: 'prod',
    debug: false,
    repoRoot: $repoRoot,
    dbPath: $dbPath,
    basePath: $basePath,
    mode: $mode,
    storageRoot: $storageDir,
    clock: $clock,
);
$kernel->boot();

$request = Request::createFromGlobals();
$response = $kernel->handle($request);
$response->send();
$kernel->terminate($request, $response);
