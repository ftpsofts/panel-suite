<?php

/**
 * Plugin Name: Panel Suite WordPress Adapter
 * Plugin URI: https://github.com/ftpsofts/panel-suite
 * Description: WordPress Admin mount, REST endpoints, $wpdb/WP_Query flat-limited persistence, Capability RBAC, and Multisite isolation for Panel Suite.
 * Version: 0.1.0-rc.1
 * Requires at least: 6.7
 * Requires PHP: 8.4
 * Author: Fintech Point Software Solutions
 * License: GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: panel-suite
 */

declare(strict_types=1);

if (! defined('ABSPATH')) {
    return;
}

if (defined('PANEL_SUITE_WP_BOOTED')) {
    return;
}
define('PANEL_SUITE_WP_BOOTED', true);
define('PANEL_SUITE_WP_PLUGIN_FILE', __FILE__);
