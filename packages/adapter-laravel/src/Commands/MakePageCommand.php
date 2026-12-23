<?php

declare(strict_types=1);

namespace PanelSuite\Laravel\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Str;

final class MakePageCommand extends Command
{
    protected $signature = 'panel-suite:make-page {name : Page singular name} {--force : Overwrite existing page}';

    protected $description = 'Scaffold a Panel Suite custom page definition.';

    public function handle(): int
    {
        $name = Str::studly((string) $this->argument('name'));
        $slug = Str::kebab($name);
        $target = app_path("PanelSuite/Pages/{$name}Page.php");

        if (file_exists($target) && ! $this->option('force')) {
            $this->warn("Page already exists (use --force to overwrite): {$target}");

            return self::FAILURE;
        }

        if (! is_dir(dirname($target))) {
            mkdir(dirname($target), 0775, true);
        }

        $stub = <<<PHP
<?php

declare(strict_types=1);

namespace App\PanelSuite\Pages;

use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Schema\PageDefinition;

final class {$name}Page
{
    public static function make(): PageDefinition
    {
        return new PageDefinition(
            slug: '{$slug}',
            label: '{$name}',
            canAccess: static fn (RequestContext \$ctx): bool => \$ctx->principal !== null,
            dataProvider: static fn (RequestContext \$ctx): array => ['page' => '{$slug}'],
        );
    }
}
PHP;
        file_put_contents($target, $stub . "\n");
        $this->info("Created {$target}");

        return self::SUCCESS;
    }
}
