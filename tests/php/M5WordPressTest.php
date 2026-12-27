<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use PHPUnit\Framework\TestCase;

/**
 * Verifies the WordPress GPL-2.0-or-later adapter against real WordPress 7.2 + sqlite-database-integration:
 * - Real wpdb, WP_User capabilities, nonce!=authorization enforcement, multisite isolation, WP_Query, plugin conflict isolation
 * - Flat-limited capability rejections (zero silent filter omission)
 * - Strict GPL-2.0-or-later vs MIT licensing boundary isolation across workspace
 */
final class M5WordPressTest extends TestCase
{
    public function test_real_wordpress_7_2_multisite_capabilities_nonce_security_and_plugin_isolation(): void
    {
        $repoRoot = dirname(__DIR__, 2);
        $harness = $repoRoot . '/tests/php/run_m5_wp_real_harness.php';
        $cmd = sprintf('php %s', escapeshellarg($harness));
        $descriptors = [1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
        $proc = proc_open($cmd, $descriptors, $pipes, $repoRoot);
        self::assertIsResource($proc);
        $stdout = stream_get_contents($pipes[1]);
        $stderr = stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        $code = proc_close($proc);

        self::assertSame(0, $code, "WordPress 7.2 real harness failed (exit {$code}):\nSTDOUT: {$stdout}\nSTDERR: {$stderr}");
        $summary = json_decode(trim((string) $stdout), true, 512, JSON_THROW_ON_ERROR);
        self::assertSame('ok', $summary['status']);
        self::assertSame('7.2', $summary['wp_version']);
        self::assertSame('flat-limited', $summary['capability_tier']);
        self::assertTrue($summary['nonce_without_cap_rejected']);
        self::assertTrue($summary['multisite_isolation_verified']);
        self::assertTrue($summary['plugin_conflict_isolated']);
        self::assertTrue($summary['wp_query_verified']);
    }

    public function test_gpl_2_0_or_later_and_mit_license_boundary_isolation(): void
    {
        $repoRoot = dirname(__DIR__, 2);

        // 1. WordPress adapter MUST be GPL-2.0-or-later with GPLv2 LICENSE & plugin header
        $wpComposer = json_decode((string) file_get_contents($repoRoot . '/packages/adapter-wordpress/composer.json'), true, 512, JSON_THROW_ON_ERROR);
        self::assertSame('GPL-2.0-or-later', $wpComposer['license']);
        self::assertFileExists($repoRoot . '/packages/adapter-wordpress/LICENSE');
        self::assertStringContainsString('GNU GENERAL PUBLIC LICENSE', (string) file_get_contents($repoRoot . '/packages/adapter-wordpress/LICENSE'));
        self::assertStringContainsString('License: GPL-2.0-or-later', (string) file_get_contents($repoRoot . '/packages/adapter-wordpress/panel-suite.php'));

        // 2. All other packages remain strictly MIT and have zero imports/dependencies on adapter-wordpress
        $mitComposers = glob($repoRoot . '/packages/*/composer.json') ?: [];
        foreach ($mitComposers as $file) {
            if (str_contains(str_replace('\\', '/', $file), '/adapter-wordpress/')) {
                continue;
            }
            $data = json_decode((string) file_get_contents($file), true, 512, JSON_THROW_ON_ERROR);
            self::assertSame('MIT', $data['license'], "Expected MIT license in {$file}");
            self::assertArrayNotHasKey('ftpsofts/panel-suite-adapter-wordpress', $data['require'] ?? [], "MIT package {$file} must NOT depend on GPL adapter-wordpress");
            self::assertArrayNotHasKey('panel-suite/adapter-wordpress', $data['require'] ?? [], "MIT package {$file} must NOT depend on GPL adapter-wordpress");
        }

        // 3. No PHP source in any MIT package references PanelSuite\WordPress
        $it = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($repoRoot . '/packages', \FilesystemIterator::SKIP_DOTS));
        foreach ($it as $item) {
            if (! $item->isFile() || $item->getExtension() !== 'php') {
                continue;
            }
            $path = $item->getPathname();
            if (str_contains(str_replace('\\', '/', $path), '/adapter-wordpress/')) {
                continue;
            }
            $content = (string) file_get_contents($path);
            self::assertStringNotContainsString('PanelSuite\\WordPress', $content, "MIT source {$path} must NOT import PanelSuite\\WordPress");
        }
    }
}
