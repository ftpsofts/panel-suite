<?php

declare(strict_types=1);

namespace PanelSuite\Laravel\Commands;

use Illuminate\Console\Command;

final class DoctorCommand extends Command
{
    protected $signature = 'panel-suite:doctor';

    protected $description = 'Inspect Panel Suite PHP runtime, extensions, and state topology with redacted secrets.';

    public function handle(): int
    {
        $report = [
            'php_version' => PHP_VERSION,
            'pdo_sqlite' => extension_loaded('pdo_sqlite'),
            'openswoole' => extension_loaded('openswoole'),
            'config_present' => file_exists(base_path('config/panel-suite.php')),
        ];
        $this->line((string) json_encode($report, JSON_PRETTY_PRINT));

        return self::SUCCESS;
    }
}
