<p align="left">
  <img src="../assets/ftpsofts-logo.jpg" alt="FTPSofts" height="36" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../assets/stacks/wordpress.svg" alt="WordPress" height="44" />
</p>

# WordPress (`$wpdb`) Admin Stack Guide

Embed structured Panel Suite tables, forms, masked fields, and tenant-scoped resources directly inside WordPress Admin (`7.2+`) with WordPress Capabilities RBAC and real Multisite blog isolation.

> **Licensing notice (`OQ-002`):** `packages/adapter-wordpress` is licensed strictly under **`GPL-2.0-or-later`** to remain compatible with WordPress PHP APIs. Panel Suite core packages and all other adapters remain `MIT` and never import WordPress code.

- **Package:** `ftpsofts/panel-suite-adapter-wordpress` / `panel-suite-wordpress-0.1.0-rc.1.zip` (`GPL-2.0-or-later`, [composer.json](../../packages/adapter-wordpress/composer.json))
- **Persistence tier:** `flat-limited` (single-table CRUD, sorting, search, optimistic version checks, and multisite isolation pass; relational joins like `orders.list` fail explicitly with HTTP `422 CAPABILITY_UNSUPPORTED`)
- **Security rules enforced:** WordPress nonces alone are never treated as authorization; capabilities (`panel_suite_view`, `panel_suite_create`, etc.) and multisite `blog_id` boundaries are verified on every bootstrap and intent.
- **Working example:** [examples/wordpress-m5/index.php](../../examples/wordpress-m5/index.php)

## 0. Installation (Plugin ZIP / Composer + Optional CLI & UI)

**1. Backend plugin (GPL-2.0-or-later):**
- **Recommended (WordPress Admin upload):** Download `panel-suite-wordpress-0.1.0-rc.1.zip` from the GitHub Release, upload via **Plugins → Add New → Upload Plugin**, and activate.
- **Composer (Bedrock / managed WP):**
  ```bash
  # Current RC (0.1.0-rc.1)
  composer require ftpsofts/panel-suite-adapter-wordpress:^0.1.0-rc.1

  # Upcoming stable (0.1.x)
  composer require ftpsofts/panel-suite-adapter-wordpress:^0.1
  ```

**2. Optional CLI & Frontend UI host (npm):**
```bash
npm i -g @ftpsofts/panel-suite-cli@rc      # stable: @ftpsofts/panel-suite-cli
pnpm add @ftpsofts/panel-suite-ui-html@rc  # zero-build HTML needs no bundler; or ui-react / ui-vue / ui-svelte / ui-angular
```

## 1. Mount Inside WordPress

After WordPress boots (`wp-settings.php` or plugin load):

```php
require_once __DIR__ . '/packages/adapter-wordpress/panel-suite.php';

use PanelSuite\Core\Protocol\PanelDispatcher;
use PanelSuite\WordPress\Auth\WordPressCapabilityPolicy;
use PanelSuite\WordPress\Persistence\WpdbPersistenceAdapter;
use PanelSuite\WordPress\State\WpdbIdempotencyLedger;
use PanelSuite\WordPress\State\WpdbStateStore;

global $wpdb;

$dispatcher = new PanelDispatcher(
    panel: $panel,
    persistence: new WpdbPersistenceAdapter($wpdb),
    stateStore: new WpdbStateStore($wpdb),
    idempotency: new WpdbIdempotencyLedger($wpdb),
    policy: new WordPressCapabilityPolicy(['t-acme' => 1, 't-beta' => 2]),
);
```

## 2. Capability & Multisite Guarantees

- Flat resources (`customers`) work across all 5 frontend hosts (`HTML`, `React`, `Vue`, `Svelte`, `Angular`) with canonical masked formatting (`***-001`) and currency display (`$1,234.57`).
- Cross-table joins (`orders.list`) reject loudly with `422 CAPABILITY_UNSUPPORTED` rather than returning unjoined or unscoped data.
- Switching between WordPress Multisite blogs restores active `$wpdb` prefixes cleanly inside `finally` blocks even if a callback throws.

[Back to Main README](../../README.md) · [Licensing Policy](../../LICENSING.md)
