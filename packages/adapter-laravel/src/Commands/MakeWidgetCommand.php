<?php

declare(strict_types=1);

namespace PanelSuite\Laravel\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Str;

final class MakeWidgetCommand extends Command
{
    protected $signature = 'panel-suite:make-widget {name : Widget singular name} {--kind=stats : Widget kind (stats|chart|table|custom)} {--force : Overwrite existing widget}';

    protected $description = 'Scaffold a Panel Suite dashboard widget definition.';

    public function handle(): int
    {
        $name = Str::studly((string) $this->argument('name'));
        $id = Str::kebab($name);
        $kind = (string) ($this->option('kind') ?: 'stats');
        $target = app_path("PanelSuite/Widgets/{$name}Widget.php");

        if (file_exists($target) && ! $this->option('force')) {
            $this->warn("Widget already exists (use --force to overwrite): {$target}");

            return self::FAILURE;
        }

        if (! is_dir(dirname($target))) {
            mkdir(dirname($target), 0775, true);
        }

        $stub = <<<PHP
<?php

declare(strict_types=1);

namespace App\PanelSuite\Widgets;

use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\RequestContext;
use PanelSuite\Core\Formatting\DisplayFormatter;
use PanelSuite\Core\Schema\WidgetDefinition;

final class {$name}Widget
{
    public static function make(): WidgetDefinition
    {
        return new WidgetDefinition(
            id: '{$id}',
            kind: '{$kind}',
            label: '{$name}',
            lazy: true,
            canView: static fn (RequestContext \$ctx): bool => \$ctx->principal !== null,
            dataProvider: static fn (RequestContext \$ctx, PersistencePort \$p, DisplayFormatter \$fmt): array => ['widget' => '{$id}'],
        );
    }
}
PHP;
        file_put_contents($target, $stub . "\n");
        $this->info("Created {$target}");

        return self::SUCCESS;
    }
}
