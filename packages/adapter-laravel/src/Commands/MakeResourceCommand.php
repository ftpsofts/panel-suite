<?php

declare(strict_types=1);

namespace PanelSuite\Laravel\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Str;

final class MakeResourceCommand extends Command
{
    protected $signature = 'panel-suite:make-resource {name : Resource singular name} {--force : Overwrite existing resource}';

    protected $description = 'Scaffold a Panel Suite resource definition.';

    public function handle(): int
    {
        $name = Str::studly((string) $this->argument('name'));
        $slug = Str::plural(Str::kebab($name));
        $target = app_path("PanelSuite/Resources/{$name}Resource.php");

        if (file_exists($target) && ! $this->option('force')) {
            $this->warn("Resource already exists (use --force to overwrite): {$target}");

            return self::FAILURE;
        }

        if (! is_dir(dirname($target))) {
            mkdir(dirname($target), 0775, true);
        }

        $stub = <<<PHP
<?php

declare(strict_types=1);

namespace App\PanelSuite\Resources;

use PanelSuite\Core\Schema\ColumnDefinition;
use PanelSuite\Core\Schema\FieldDefinition;
use PanelSuite\Core\Schema\ResourceDefinition;

final class {$name}Resource
{
    public static function make(): ResourceDefinition
    {
        return new ResourceDefinition(
            slug: '{$slug}',
            label: '{$name}',
            pluralLabel: '{$name}s',
            table: '{$slug}',
            fields: [
                new FieldDefinition(name: 'name', label: 'Name', type: 'text', required: true),
            ],
            columns: [
                new ColumnDefinition(name: 'name', label: 'Name', sortable: true, searchable: true),
            ],
            searchableColumns: ['name'],
            sortableColumns: ['id', 'name'],
        );
    }
}
PHP;
        file_put_contents($target, $stub . "\n");
        $this->info("Created {$target}");

        return self::SUCCESS;
    }
}
