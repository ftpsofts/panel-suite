<?php

declare(strict_types=1);

namespace PanelSuite\Tests;

use PHPUnit\Framework\TestCase;
use RecursiveDirectoryIterator;
use RecursiveIteratorIterator;

final class ArchitectureBoundaryTest extends TestCase
{
    public function testBackendPhpCoreHasZeroForbiddenImportsOrMutableGlobals(): void
    {
        $coreDir = dirname(__DIR__, 2) . '/packages/backend-php-core/src';
        $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($coreDir));

        $forbiddenPatterns = [
            'Illuminate\\' => 'backend-php-core must not import Illuminate/Laravel',
            'Laravel\\' => 'backend-php-core must not import Laravel packages',
            'Symfony\\Component\\Http' => 'backend-php-core must not import Symfony HTTP',
            'use PDO;' => 'backend-php-core must not depend directly on PDO',
            'new PDO(' => 'backend-php-core must not instantiate PDO directly',
            'Redis' => 'backend-php-core must not depend on Redis clients',
            '$_SERVER' => 'backend-php-core must not read $_SERVER superglobals',
            '$_SESSION' => 'backend-php-core must not read $_SESSION superglobals',
            '$_GET' => 'backend-php-core must not read $_GET superglobals',
            '$_POST' => 'backend-php-core must not read $_POST superglobals',
            'global $' => 'backend-php-core must not use PHP global variables',
        ];

        $checked = 0;
        foreach ($it as $file) {
            if (! $file->isFile() || $file->getExtension() !== 'php') {
                continue;
            }
            $checked++;
            $contents = (string) file_get_contents($file->getPathname());
            foreach ($forbiddenPatterns as $needle => $msg) {
                self::assertStringNotContainsString($needle, $contents, "{$msg} (found in {$file->getPathname()})");
            }
            self::assertDoesNotMatchRegularExpression(
                '/<(?:div|span|form|table|input|script)\b/i',
                $contents,
                "backend-php-core must not generate HTML strings ({$file->getPathname()})",
            );
        }

        self::assertGreaterThan(10, $checked);
    }
}
