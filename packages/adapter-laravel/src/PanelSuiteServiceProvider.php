<?php

declare(strict_types=1);

namespace PanelSuite\Laravel;

use Illuminate\Support\ServiceProvider;
use PanelSuite\Laravel\Commands\InstallCommand;
use PanelSuite\Laravel\Commands\MakeResourceCommand;

final class PanelSuiteServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        // Bindings are registered explicitly per panel without mutable request globals.
    }

    public function boot(): void
    {
        if ($this->app->runningInConsole()) {
            $this->commands([
                InstallCommand::class,
                MakeResourceCommand::class,
            ]);
        }
    }
}
