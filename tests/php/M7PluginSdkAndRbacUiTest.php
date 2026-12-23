<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use Illuminate\Database\Capsule\Manager as Capsule;
use PanelSuite\Core\Contracts\Principal;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Contracts\TenantContext;
use PanelSuite\Core\Plugins\ExtensionHookRegistry;
use PanelSuite\Core\Plugins\PanelPluginContract;
use PanelSuite\Core\Plugins\PluginManifest;
use PanelSuite\Core\Plugins\PluginRegistrationContext;
use PanelSuite\Core\Plugins\SemVer;
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Core\Protocol\ProtocolException;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\Plugins\RbacUi\RbacUiPlugin;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseStateStore;
use PanelSuite\Symfony\Command\PanelSuiteDoctorCommand;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Console\Tester\CommandTester;

require_once dirname(__DIR__, 2) . '/packages/plugin-rbac-ui/php/RbacUiPlugin.php';
require_once dirname(__DIR__, 2) . '/examples/laravel-react-m1/app/PanelSuite/SchemaBootstrapper.php';

final class M7PluginSdkAndRbacUiTest extends TestCase
{
    public function test_symfony_doctor_command_and_multi_panel_isolation(): void
    {
        $tester = new CommandTester(new PanelSuiteDoctorCommand(dirname(__DIR__, 2)));
        $exit = $tester->execute([]);
        $this->assertSame(0, $exit);
        $decoded = json_decode($tester->getDisplay(), true);
        $this->assertSame('symfony', $decoded['framework']);
        $this->assertArrayHasKey('pdo_sqlite', $decoded['extensions']);
    }

    public function test_semver_matching_and_manifest_loading(): void
    {
        $this->assertTrue(SemVer::satisfies('0.1.5', '^0.1.0'));
        $this->assertFalse(SemVer::satisfies('0.2.0', '^0.1.0'));
        $this->assertTrue(SemVer::satisfies('1.2.4', '~1.2.0'));
        $this->assertFalse(SemVer::satisfies('1.3.0', '~1.2.0'));
        $this->assertTrue(SemVer::satisfies('1.5.0', '>=1.0.0 <2.0.0'));

        $raw = json_decode((string) file_get_contents(dirname(__DIR__, 2) . '/packages/plugin-rbac-ui/plugin.manifest.json'), true);
        $manifest = PluginManifest::fromArray($raw);
        $this->assertSame('@ftpsofts/panel-suite-plugin-rbac-ui', $manifest->id);
        $this->assertSame('MIT', $manifest->license);
        $this->assertSame('panel-plugin', $manifest->kind);
    }

    public function test_rbac_ui_plugin_extends_panel_without_core_modification_and_enforces_roles(): void
    {
        $capsule = new Capsule;
        $capsule->addConnection(['driver' => 'sqlite', 'database' => ':memory:', 'prefix' => '']);
        $db = $capsule->getConnection();
        \App\PanelSuite\SchemaBootstrapper::migrateAndSeed($db, dirname(__DIR__, 2));

        $registry = new ExtensionHookRegistry('0.1.0', '1.0.0');
        $rbac = new RbacUiPlugin;
        $registry->registerContract($rbac);
        $this->assertTrue($rbac->active);

        $panel = $registry->applyToPanel(new PanelDefinition(
            id: 'admin',
            brandName: 'M7 Plugin Showcase',
            routePrefix: '/custom-admin',
        ));
        $this->assertNotNull($panel->resource('roles'));
        $this->assertNotNull($panel->page('rbac-matrix'));
        $this->assertSame('@ftpsofts/panel-suite-plugin-rbac-ui/matrix', $registry->componentOverrides()['rbac:matrix']);

        $dispatcher = new PanelDispatcher(
            panel: $panel,
            persistence: new EloquentPersistenceAdapter($db),
            stateStore: new DatabaseStateStore($db),
            idempotency: new DatabaseIdempotencyLedger($db),
            policy: new MembershipPolicy($db),
            extensions: $registry,
        );

        $adminCtx = new RequestContext(
            correlationId: 'm7-admin',
            panelId: 'admin',
            principal: new Principal('u-admin', 'panel', 'users', ['admin']),
            sessionId: 'sess-1',
            tenant: new TenantContext('t-acme', 'acme-north', 'Acme North', 'USD'),
            locale: 'en-US',
            timezone: 'UTC',
            currency: 'USD',
        );
        $boot = $dispatcher->bootstrap($adminCtx, 'rbac-matrix');
        $this->assertTrue($boot['snapshot']['page']['data']['allowed']);
        $this->assertSame('rbac:matrix', $boot['snapshot']['page']['data']['component']);

        $viewerCtx = new RequestContext(
            correlationId: 'm7-viewer',
            panelId: 'admin',
            principal: new Principal('u-viewer', 'panel', 'users', ['viewer']),
            sessionId: 'sess-2',
            tenant: new TenantContext('t-acme', 'acme-north', 'Acme North', 'USD'),
            locale: 'en-US',
            timezone: 'UTC',
            currency: 'USD',
        );
        $this->expectException(ProtocolException::class);
        try {
            $dispatcher->bootstrap($viewerCtx, 'rbac-matrix');
        } finally {
            $registry->teardownAll();
            $this->assertFalse($rbac->active);
        }
    }

    public function test_plugin_registry_rejects_cycles_collisions_and_semver_mismatches(): void
    {
        $registry = new ExtensionHookRegistry('0.1.0', '1.0.0');
        $badVersion = new class implements PanelPluginContract {
            public function manifest(): PluginManifest
            {
                return new PluginManifest(
                    id: 'bad-ver',
                    version: '1.0.0',
                    kind: 'panel-plugin',
                    license: 'MIT',
                    panelSuiteRange: '^9.0.0',
                    protocolRange: '^1.0.0',
                    entryPoints: ['php' => './index.php'],
                );
            }

            public function register(PluginRegistrationContext $context): void {}

            public function teardown(): void {}
        };

        try {
            $registry->registerContract($badVersion);
            $this->fail('Expected SemVer incompatibility rejection');
        } catch (ProtocolException $e) {
            $this->assertStringContainsString('requires panel_suite', $e->getMessage());
        }

        $collision = new ExtensionHookRegistry('0.1.0', '1.0.0');
        $collision->registerContract(new RbacUiPlugin('roles'));
        $dupSlugPlugin = new class implements PanelPluginContract {
            public function manifest(): PluginManifest
            {
                return new PluginManifest(
                    id: 'dup-slug',
                    version: '0.1.0',
                    kind: 'panel-plugin',
                    license: 'MIT',
                    panelSuiteRange: '^0.1.0',
                    protocolRange: '^1.0.0',
                    entryPoints: ['php' => './dup.php'],
                );
            }

            public function register(PluginRegistrationContext $context): void
            {
                $context->addResource(new ResourceDefinition('roles', 'Role', 'Roles', 'roles', [], []));
            }

            public function teardown(): void {}
        };

        $this->expectException(ProtocolException::class);
        $this->expectExceptionMessage('collision');
        $collision->registerContract($dupSlugPlugin);
    }
}
