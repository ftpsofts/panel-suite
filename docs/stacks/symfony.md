<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/symfony.svg" alt="Symfony" height="44" />
</p>

# Symfony + Doctrine Stack Guide

Use Panel Suite inside Symfony 8 applications backed by Doctrine DBAL/ORM, Symfony Security Voters, Symfony CSRF protection, and Twig server-side HTML templates. Long-lived OpenSwoole workers reset cleanly between requests using Symfony's `ResetInterface`.

- **Packages:** `ftpsofts/panel-suite-backend-php-core`, `ftpsofts/panel-suite-adapter-symfony`, `ftpsofts/panel-suite-persistence-doctrine`, `ftpsofts/panel-suite-render-html-php`, `twig/twig`
- **Persistence tier:** `relational-full` (all 15 conformance scenarios)
- **Tested runtimes:** `php-fpm` / PHP built-in server (`8.4.29`), OpenSwoole (`26.2.0`)
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 0. Installation (Backend + CLI / Frontend UI)

**1. Backend runtime packages (Packagist):**
```bash
# Current RC (0.1.0-rc.1)
composer require ftpsofts/panel-suite-adapter-symfony:^0.1.0-rc.1 ftpsofts/panel-suite-persistence-doctrine:^0.1.0-rc.1

# Upcoming stable (0.1.x)
composer require ftpsofts/panel-suite-adapter-symfony:^0.1 ftpsofts/panel-suite-persistence-doctrine:^0.1
```

**2. CLI & Frontend UI host (npm):**
```bash
npm i -g @ftpsofts/panel-suite-cli@rc      # stable: @ftpsofts/panel-suite-cli
pnpm add @ftpsofts/panel-suite-ui-html@rc  # zero-build HTML needs no bundler; or ui-react / ui-vue / ui-svelte / ui-angular
```

## 1. Boot Panel Suite in Your Symfony Kernel

See the working reference implementation in [examples/symfony-m5/SymfonyM5Kernel.php](../../examples/symfony-m5/SymfonyM5Kernel.php) and [examples/symfony-m5/index.php](../../examples/symfony-m5/index.php):

```php
use App\SymfonyM5\SymfonyM5Kernel;
use Symfony\Component\HttpFoundation\Request;

$kernel = new SymfonyM5Kernel(
    environment: 'prod',
    debug: false,
    repoRoot: $projectRoot,
    dbPath: $sqlitePath,
    basePath: '/admin-proxy',
    mode: 'html', // 'html' for Twig + ui-html, or 'react' / SPA dir for React/Vue/Svelte/Angular
);
$kernel->boot();

$request = Request::createFromGlobals();
$response = $kernel->handle($request);
$response->send();
$kernel->terminate($request, $response);
```

## 2. Persistence & Security Wiring

Inside your container or kernel, Symfony services remain decoupled per request:
- `DoctrinePersistenceAdapter`: translates `TableQuery`, joins, soft deletes, and optimistic version checks onto Doctrine DBAL/ORM without global state.
- `SymfonyVoterPolicy` + `SymfonyRequestContextFactory`: converts the authenticated actor and active tenant into an immutable `RequestContext`.
- `TwigHtmlPanelRenderer`: renders escaped HTML fragments matching strict `Content-Security-Policy` headers without `unsafe-eval`.
- `PanelSuite\Symfony\Command\PanelSuiteDoctorCommand`: registers `panel-suite:doctor` in Symfony Console.

## 3. Serve React, Vue, Svelte, or Angular Assets

Set `PANEL_SUITE_MODE=react` and point `PANEL_SUITE_SPA_DIR` to the compiled `dist` folder (`examples/vue-mixed-m6/dist`, `examples/svelte-mixed-m6/dist`, `examples/angular-mixed-m6/dist/browser`, or `examples/react-mixed-m2/public/dist`). Symfony injects a per-request CSP `nonce` and reverse-proxy base path automatically.

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)
