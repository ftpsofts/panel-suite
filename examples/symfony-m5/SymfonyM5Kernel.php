<?php

declare(strict_types=1);

namespace App\SymfonyM5;

use App\PanelSuite\ReferenceDomainPanelFactory;
use Doctrine\ORM\EntityManagerInterface;
use PanelSuite\Core\Contracts\ClockPort;
use PanelSuite\Core\Contracts\SystemClock;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Laravel\Storage\LocalStorageAdapter;
use PanelSuite\Persistence\Doctrine\DoctrineIdempotencyLedger;
use PanelSuite\Persistence\Doctrine\DoctrineOutboxStore;
use PanelSuite\Persistence\Doctrine\DoctrinePersistenceAdapter;
use PanelSuite\Persistence\Doctrine\DoctrineSchemaBootstrapper;
use PanelSuite\Persistence\Doctrine\DoctrineStateStore;
use PanelSuite\Symfony\Http\SymfonyCsrfGuard;
use PanelSuite\Symfony\Http\SymfonyPanelController;
use PanelSuite\Symfony\Http\SymfonyRequestContextFactory;
use PanelSuite\Symfony\PanelSuiteBundle;
use PanelSuite\Symfony\Security\SymfonyVoterPolicy;
use PanelSuite\Symfony\View\TwigHtmlPanelRenderer;
use Symfony\Bundle\FrameworkBundle\FrameworkBundle;
use Symfony\Bundle\FrameworkBundle\Kernel\MicroKernelTrait;
use Symfony\Component\DependencyInjection\Loader\Configurator\ContainerConfigurator;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Kernel as BaseKernel;
use Symfony\Component\Routing\Loader\Configurator\RoutingConfigurator;

require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/ReferenceDomainPanelFactory.php';

/**
 * Runnable Symfony 8.2 FrameworkBundle + MicroKernelTrait app backed by Doctrine ORM + Twig + Security Voters.
 */
final class SymfonyM5Kernel extends BaseKernel
{
    use MicroKernelTrait;

    private ?EntityManagerInterface $em = null;
    private ?SymfonyPanelController $panelController = null;
    private ?SymfonyRequestContextFactory $ctxFactory = null;
    private ?SymfonyCsrfGuard $csrfGuard = null;

    public function __construct(
        string $environment,
        bool $debug,
        private readonly string $repoRoot,
        private readonly string $dbPath = ':memory:',
        private readonly string $basePath = '/admin-proxy',
        private readonly string $mode = 'html',
        private readonly string $storageRoot = '',
        private readonly ClockPort $clock = new SystemClock,
    ) {
        parent::__construct($environment, $debug);
    }

    public function registerBundles(): iterable
    {
        yield new FrameworkBundle;
        yield new PanelSuiteBundle;
    }

    public function getProjectDir(): string
    {
        return __DIR__;
    }

    public function getCacheDir(): string
    {
        return sys_get_temp_dir() . '/ps-symfony-cache-' . md5(__FILE__ . $this->dbPath . $this->mode);
    }

    public function getLogDir(): string
    {
        return sys_get_temp_dir() . '/ps-symfony-logs';
    }

    protected function configureContainer(ContainerConfigurator $container): void
    {
        $container->extension('framework', [
            'secret' => 'm5-symfony-secret',
            'http_method_override' => false,
            'test' => $this->environment === 'test',
        ]);
    }

    protected function configureRoutes(RoutingConfigurator $routes): void
    {
        $routes->add('panel_suite_catchall', '/{any}')
            ->requirements(['any' => '.*'])
            ->defaults(['any' => ''])
            ->controller([$this, 'dispatchPanelRequest']);
    }

    public function dispatchPanelRequest(Request $request): Response
    {
        return $this->panelController()->handle($request);
    }

    public function contextFactory(): SymfonyRequestContextFactory
    {
        $this->panelController();
        assert($this->ctxFactory !== null);

        return $this->ctxFactory;
    }

    public function csrfToken(): string
    {
        $this->panelController();
        assert($this->csrfGuard !== null);

        return $this->csrfGuard->getTokenValue();
    }

    public function entityManager(): EntityManagerInterface
    {
        $this->panelController();
        assert($this->em !== null);

        return $this->em;
    }

    private function panelController(): SymfonyPanelController
    {
        if ($this->panelController !== null) {
            return $this->panelController;
        }

        $this->em = DoctrinePersistenceAdapter::createSqliteEntityManager($this->dbPath);
        DoctrineSchemaBootstrapper::migrateAndSeed($this->em->getConnection(), $this->repoRoot);

        $conn = $this->em->getConnection();
        $storageDir = $this->storageRoot !== '' ? $this->storageRoot : (sys_get_temp_dir() . '/ps-sf-storage-' . getmypid());
        $panel = ReferenceDomainPanelFactory::panelDefinition();
        $persistence = new DoctrinePersistenceAdapter($this->em);
        $stateStore = new DoctrineStateStore($this->em);
        $idempotency = new DoctrineIdempotencyLedger($conn);
        $outbox = new DoctrineOutboxStore($conn);
        $policy = new SymfonyVoterPolicy($conn);
        $storage = new LocalStorageAdapter($storageDir . '/q', $storageDir . '/d');

        $dispatcher = new PanelDispatcher(
            panel: $panel,
            persistence: $persistence,
            stateStore: $stateStore,
            idempotency: $idempotency,
            policy: $policy,
            storage: $storage,
            outbox: $outbox,
        );

        $this->ctxFactory = new SymfonyRequestContextFactory($conn, $this->clock);
        $this->csrfGuard = new SymfonyCsrfGuard;
        $this->panelController = new SymfonyPanelController(
            panel: $panel,
            dispatcher: $dispatcher,
            contextFactory: $this->ctxFactory,
            persistence: $persistence,
            stateStore: $stateStore,
            csrfGuard: $this->csrfGuard,
            renderer: new TwigHtmlPanelRenderer,
            basePath: $this->basePath,
            runtimeId: extension_loaded('openswoole') ? 'symfony-httpkernel' : 'php-fpm',
            uiHtmlDistDir: $this->repoRoot . '/packages/ui-html/dist',
            reactDistDir: getenv('PANEL_SUITE_SPA_DIR') ?: ($this->repoRoot . '/examples/react-mixed-m2/public/dist'),
            mode: $this->mode,
        );

        return $this->panelController;
    }
}
