<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/laravel.svg" alt="Laravel" height="44" />
</p>

# Laravel + Eloquent Stack Guide

Build an admin panel inside Laravel using Eloquent models, standard PHP requests (`php-fpm`), or persistent Laravel Octane / OpenSwoole workers. You describe resources and permissions in PHP; Panel Suite handles table queries, live dependent fields, optimistic locking, and UI projection.

- **Packages:** `ftpsofts/panel-suite-backend-php-core`, `ftpsofts/panel-suite-adapter-laravel`, `ftpsofts/panel-suite-persistence-eloquent`, `ftpsofts/panel-suite-state-database`, `ftpsofts/panel-suite-render-html-php`
- **Persistence tier:** `relational-full` (all 15 conformance scenarios)
- **Tested runtimes:** `php-fpm` (`8.4.29`), Laravel Octane / OpenSwoole (`26.2.0`)
- **License:** `MIT` ([Fintech Point Software Solutions](../../LICENSE))

## 0. Installation (Backend + CLI / Frontend UI)

**1. Backend runtime package (Packagist):**
```bash
# Current RC (0.1.0-rc.1)
composer require ftpsofts/panel-suite-adapter-laravel:^0.1.0-rc.1 ftpsofts/panel-suite-render-html-php:^0.1.0-rc.1

# Upcoming stable (0.1.x)
composer require ftpsofts/panel-suite-adapter-laravel:^0.1 ftpsofts/panel-suite-render-html-php:^0.1
```

**2. CLI & Frontend UI host (npm):**
```bash
# Global CLI (exposes `psuite` and `panel-suite`)
npm i -g @ftpsofts/panel-suite-cli@rc      # stable: @ftpsofts/panel-suite-cli

# Pick one UI host (zero-build HTML progressive enhancement needs no JS bundler)
pnpm add @ftpsofts/panel-suite-ui-html@rc  # or ui-react / ui-vue / ui-svelte / ui-angular (stable: omit @rc)
```

## 1. Define a Resource and Panel

Keep domain rules explicit using `ResourceDefinition`, `FieldDefinition`, and `ColumnDefinition` inside your application directory (see [examples/html-nobundler-m2/M2PanelFactory.php](../../examples/html-nobundler-m2/M2PanelFactory.php)):

```php
use PanelSuite\Core\Schema\ColumnDefinition;
use PanelSuite\Core\Schema\FieldDefinition;
use PanelSuite\Core\Schema\Get;
use PanelSuite\Core\Schema\PanelDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;
use PanelSuite\Core\Schema\Set;

$customers = new ResourceDefinition(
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
            type: 'select',
            required: true,
            live: true,
            options: ['US' => 'United States', 'CA' => 'Canada', 'DE' => 'Germany'],
            afterStateUpdated: static function (mixed $state, Get $get, Set $set): void {
                $prefix = $state === 'CA' ? 'CA-' : ($state === 'DE' ? 'DE-' : 'US-');
                $set('notes', "Tax Region: {$prefix}");
            },
        ),
        new FieldDefinition(name: 'credit_limit', label: 'Credit Limit', type: 'decimal', formatKind: 'currency'),
        new FieldDefinition(name: 'notes', label: 'Notes', type: 'textarea'),
    ],
    columns: [
        new ColumnDefinition(name: 'name', label: 'Name', sortable: true, searchable: true),
        new ColumnDefinition(name: 'credit_limit', label: 'Credit Limit', formatKind: 'currency', sortable: true),
    ],
    searchableColumns: ['name', 'email'],
    sortableColumns: ['id', 'name', 'credit_limit'],
);

$panel = new PanelDefinition(
    id: 'admin',
    brandName: 'Acme Operations',
    routePrefix: '/panels/admin',
    resources: ['customers' => $customers],
);
```

## 2. Mount the Dispatcher and Persistence Layer

Connect `EloquentPersistenceAdapter`, `DatabaseStateStore` (or `RedisStateStore` for multi-node deployments), and `MembershipPolicy` with zero mutable request globals:

```php
use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\Laravel\Policy\MembershipPolicy;
use PanelSuite\Persistence\Eloquent\EloquentPersistenceAdapter;
use PanelSuite\State\Database\DatabaseIdempotencyLedger;
use PanelSuite\State\Database\DatabaseOutboxStore;
use PanelSuite\State\Database\DatabaseStateStore;

$dispatcher = new PanelDispatcher(
    panel: $panel,
    persistence: new EloquentPersistenceAdapter($connection),
    stateStore: new DatabaseStateStore($connection),
    idempotency: new DatabaseIdempotencyLedger($connection),
    policy: new MembershipPolicy($connection),
    outbox: new DatabaseOutboxStore($connection),
);
```

## 3. Laravel Artisan Commands

Register `PanelSuite\Laravel\PanelSuiteServiceProvider` to access native Artisan scaffolding and diagnostics:

```bash
php artisan panel-suite:install
php artisan panel-suite:make-resource Invoice
php artisan panel-suite:make-page AuditOverview
php artisan panel-suite:make-widget RevenueStats
php artisan panel-suite:doctor
```

## 4. Pair with Any Frontend

- Zero-bundler HTML (`HtmlPanelRenderer` + `@ftpsofts/panel-suite-ui-html`): [HTML Guide](./html-nobundler.md)
- Mixed React (`shadcn` + `MUI`): [React Guide](./react.md)
- Vue 3, Svelte 5, or Angular 22 SPAs via `PANEL_SUITE_SPA_DIR`: [Vue](./vue.md) · [Svelte](./svelte.md) · [Angular](./angular.md)

[Back to Main README](../../README.md) · [Driver & Adapter Guide](../developers/building-drivers-and-adapters.md)
