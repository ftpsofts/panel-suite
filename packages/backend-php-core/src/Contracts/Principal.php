<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

final readonly class Principal
{
    /**
     * @param  list<string>  $roles
     */
    public function __construct(
        public string $id,
        public string $guard,
        public string $modelType,
        public array $roles = [],
    ) {}
}
