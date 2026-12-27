<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/slim.svg" alt="Slim PHP" height="44" />
</p>

# Slim 4 + Pure PDO Stack Guide

Slim 4 gives lightweight PSR-7 / PSR-15 PHP APIs a full admin panel with zero ORM overhead. Because pure PDO intentionally omits complex pivot-relation aggregates and nested-relation predicates, Panel Suite declares this stack as `relational-limited` and rejects unsupported operations explicitly with HTTP `422 CAPABILITY_UNSUPPORTED`.

- **Packages:** `ftpsofts/panel-suite-backend-php-core`, `ftpsofts/panel-suite-adapter-slim`, `ftpsofts/panel-suite-persistence-pdo`, `ftpsofts/panel-suite-render-html-php`
- **Persistence tier:** `relational-limited` (CRUD, search, pagination, transactions, and soft deletes pass; pivot tags & relation-count aggregates explicitly report `422 CAPABILITY_UNSUPPORTED`)
- **Tested runtimes:** `php-fpm`, OpenSwoole (`26.2.0` coroutine-isolated PSR-15)
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 0. Installation (Backend + CLI / Frontend UI)

**1. Backend runtime packages (Packagist):**
```bash
# Current RC (0.1.0-rc.1)
composer require ftpsofts/panel-suite-adapter-slim:^0.1.0-rc.1 ftpsofts/panel-suite-persistence-pdo:^0.1.0-rc.1

# Upcoming stable (0.1.x)
composer require ftpsofts/panel-suite-adapter-slim:^0.1 ftpsofts/panel-suite-persistence-pdo:^0.1
```

**2. CLI & Frontend UI host (npm):**
```bash
npm i -g @ftpsofts/panel-suite-cli@rc      # stable: @ftpsofts/panel-suite-cli
pnpm add @ftpsofts/panel-suite-ui-html@rc  # zero-build HTML needs no bundler; or ui-react / ui-vue / ui-svelte / ui-angular
```

## 1. Mount Slim with One Factory Call

See [examples/slim-m5/index.php](../../examples/slim-m5/index.php) and [packages/adapter-slim/src/SlimAppFactory.php](../../packages/adapter-slim/src/SlimAppFactory.php):

```php
use App\PanelSuite\ReferenceDomainPanelFactory;
use PanelSuite\Slim\SlimAppFactory;

$built = SlimAppFactory::create(
    panel: ReferenceDomainPanelFactory::panelDefinition(),
    repoRoot: $projectRoot,
    dbPath: __DIR__ . '/storage/panel.sqlite',
    basePath: '/admin-proxy',
    mode: 'html', // or 'react' with PANEL_SUITE_SPA_DIR set to React/Vue/Svelte/Angular build
    storageRoot: __DIR__ . '/storage/uploads',
);

$built['app']->run();
```

## 2. Explicit Capability Handling (`ADR-0004`)

`PdoPersistenceAdapter` never drops filters silently or falls back to scanning entire tables in PHP memory:
- Supported (`customers`, `orders`, `products`, transactions, optimistic updates): execute via parameterized SQL queries.
- Unsupported (`relational-full` pivot attach/detach or nested relation aggregates): fail fast with typed `CAPABILITY_UNSUPPORTED` (`422`) so developers see the boundary immediately.

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)
