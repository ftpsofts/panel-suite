<?php

declare(strict_types=1);

namespace PanelSuite\Core\Schema;

use Closure;
use PanelSuite\Core\Contracts\PersistencePort;
use PanelSuite\Core\Contracts\RequestContext;

final readonly class Get
{
    /**
     * @param  array<string, mixed>  $state
     */
    public function __construct(private array $state) {}

    public function __invoke(string $field): mixed
    {
        return $this->state[$field] ?? null;
    }
}
