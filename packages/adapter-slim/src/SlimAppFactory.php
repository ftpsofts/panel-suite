<?php

declare(strict_types=1);

namespace PanelSuite\Slim;

use PanelSuite\Core\Contracts\ClockPort;
use PanelSuite\Core\Contracts\SystemClock;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Laravel\Storage\LocalStorageAdapter;
use PanelSuite\Persistence\Pdo\PdoIdempotencyLedger;
use PanelSuite\Persistence\Pdo\PdoOutboxStore;
use PanelSuite\Persistence\Pdo\PdoPersistenceAdapter;
use PanelSuite\Persistence\Pdo\PdoSchemaBootstrapper;
use PanelSuite\Persistence\Pdo\PdoStateStore;
use PanelSuite\RenderHtml\HtmlPanelRenderer;
use PanelSuite\Slim\Http\SlimPanelController;
use PanelSuite\Slim\Middleware\PanelContextMiddleware;
use PanelSuite\Slim\Middleware\PanelCsrfMiddleware;
use PanelSuite\Slim\Policy\PdoMembershipPolicy;
use PDO;
use Psr\Container\ContainerInterface;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Slim\App;
use Slim\Factory\AppFactory;
use Slim\Psr7\Factory\ResponseFactory;

/**
 * Factory assembling a Slim 4 PSR-7/15 App wired to pure PDO persistence + capability-aware PanelDispatcher.
 */
final class SlimAppFactory
{
    /**
     * @return array{app: App<ContainerInterface|null>, pdo: PDO, dispatcher: PanelDispatcher, contextMiddleware: PanelContextMiddleware}
     */
    public static function create(
        PanelDefinition $panel,
        string $repoRoot,
        string $dbPath = ':memory:',
        string $basePath = '/admin-proxy',
        string $mode = 'html',
        ?string $storageRoot = null,
        ClockPort $clock = new SystemClock,
    ): array {
        $dsn = $dbPath === ':memory:' ? 'sqlite::memory:' : 'sqlite:' . $dbPath;
        $pdo = new PDO($dsn);
        $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        PdoSchemaBootstrapper::migrateAndSeed($pdo, $repoRoot);

        $storeDir = $storageRoot ?? (sys_get_temp_dir() . '/ps-m5-slim-' . getmypid());
        $persistence = new PdoPersistenceAdapter($pdo);
        $stateStore = new PdoStateStore($pdo);
        $dispatcher = new PanelDispatcher(
            panel: $panel,
            persistence: $persistence,
            stateStore: $stateStore,
            idempotency: new PdoIdempotencyLedger($pdo),
            policy: new PdoMembershipPolicy($pdo),
            storage: new LocalStorageAdapter($storeDir . '/q', $storeDir . '/d'),
            outbox: new PdoOutboxStore($pdo),
        );

        $contextMw = new PanelContextMiddleware($pdo, $panel->id, $panel->schemaDefinitionVersion, $basePath, $clock);
        $csrfMw = new PanelCsrfMiddleware('panel-suite-slim-csrf-secret', $basePath);
        $controller = new SlimPanelController(
            panel: $panel,
            dispatcher: $dispatcher,
            contextMiddleware: $contextMw,
            persistence: $persistence,
            stateStore: $stateStore,
            renderer: new HtmlPanelRenderer,
            basePath: $basePath,
            runtimeId: 'slim-psr7',
            uiHtmlDistDir: $repoRoot . '/packages/ui-html/dist',
            reactDistDir: getenv('PANEL_SUITE_SPA_DIR') ?: ($repoRoot . '/examples/react-mixed-m2/public/dist'),
            mode: $mode,
        );

        $app = AppFactory::create(new ResponseFactory);
        $app->addBodyParsingMiddleware();
        $app->add($csrfMw);
        $app->add($contextMw);

        $base = rtrim($basePath, '/');
        $handler = static fn (ServerRequestInterface $req, ResponseInterface $res): ResponseInterface => $controller->handle($req);

        $app->any($base . '{route:.*}', $handler);
        $app->any('{route:.*}', $handler);

        return [
            'app' => $app,
            'pdo' => $pdo,
            'dispatcher' => $dispatcher,
            'contextMiddleware' => $contextMw,
        ];
    }
}
