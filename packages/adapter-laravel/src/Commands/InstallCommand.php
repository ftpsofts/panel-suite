<?php

declare(strict_types=1);

namespace PanelSuite\Laravel\Commands;

use Illuminate\Console\Command;

final class InstallCommand extends Command
{
    protected $signature = 'panel-suite:install {--force : Overwrite existing config}';

    protected $description = 'Install Panel Suite configuration and database state tables.';

    public function handle(): int
    {
        $target = base_path('config/panel-suite.php');
        if (file_exists($target) && ! $this->option('force')) {
            $this->warn("Skipped existing file (use --force to overwrite): {$target}");

            return self::SUCCESS;
        }

        if (! is_dir(dirname($target))) {
            mkdir(dirname($target), 0775, true);
        }

        file_put_contents($target, "<?php\n\nreturn [\n    'panel_id' => 'admin',\n    'route_prefix' => '/panels',\n];\n");
        $this->info("Created {$target}");

        return self::SUCCESS;
    }
}
