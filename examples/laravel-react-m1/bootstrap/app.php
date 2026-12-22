<?php

declare(strict_types=1);

use App\PanelSuite\DemoPanelFactory;
use App\PanelSuite\SchemaBootstrapper;
use Illuminate\Foundation\Application;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;

$basePath = dirname(__DIR__);
$repoRoot = dirname($basePath, 2);

require_once $repoRoot . '/vendor/autoload.php';
require_once $basePath . '/app/PanelSuite/DemoPanelFactory.php';
require_once $basePath . '/app/PanelSuite/SchemaBootstrapper.php';

$app = Application::configure(basePath: $basePath)
    ->withProviders(\Illuminate\Support\ServiceProvider::defaultProviders()->toArray())
    ->withRouting(
        using: function () use ($basePath): void {
            $runtimeId = getenv('PANEL_SUITE_RUNTIME') ?: 'php-fpm';
            $resolveCtrl = static function () use ($runtimeId) {
                return DemoPanelFactory::controller(DB::connection(), $runtimeId);
            };

            Route::get('/health/live', static fn () => $resolveCtrl()->healthLive());
            Route::get('/health/ready', static fn () => $resolveCtrl()->healthReady());
            Route::get('/panels/{panelId}/capabilities', static fn () => $resolveCtrl()->capabilities());
            Route::get('/panels/{panelId}/bootstrap', static fn (Request $req, string $panelId) => $resolveCtrl()->bootstrap($req, $panelId));
            Route::post('/panels/{panelId}/intents', static fn (Request $req, string $panelId) => $resolveCtrl()->intent($req, $panelId));

            Route::get('/{any?}', static function (Request $req) use ($basePath) {
                $path = ltrim($req->path(), '/');
                $distDir = $basePath . '/public/dist';
                if ($path !== '' && is_file($distDir . '/' . $path)) {
                    $file = $distDir . '/' . $path;
                    $mime = str_ends_with($file, '.js') ? 'application/javascript' : (str_ends_with($file, '.css') ? 'text/css' : 'application/octet-stream');

                    return new Response((string) file_get_contents($file), 200, ['Content-Type' => $mime]);
                }
                $index = $distDir . '/index.html';
                if (is_file($index)) {
                    return new Response((string) file_get_contents($index), 200, ['Content-Type' => 'text/html; charset=utf-8']);
                }

                return new Response('Panel Suite M1 API Ready', 200);
            })->where('any', '.*');
        },
    )
    ->withMiddleware(function (): void {})
    ->withExceptions(function (): void {})
    ->create();

$app->booted(static function (Application $bootedApp) use ($repoRoot): void {
    SchemaBootstrapper::migrateAndSeed($bootedApp->make('db')->connection(), $repoRoot);
});

return $app;
