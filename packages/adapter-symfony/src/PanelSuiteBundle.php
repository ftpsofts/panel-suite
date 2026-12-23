<?php

declare(strict_types=1);

namespace PanelSuite\Symfony;

use Symfony\Component\DependencyInjection\ContainerBuilder;
use Symfony\Component\HttpKernel\Bundle\Bundle;

/**
 * Symfony Bundle integrating Panel Suite services, voters, CSRF guards, and worker resets.
 */
final class PanelSuiteBundle extends Bundle
{
    public function build(ContainerBuilder $container): void
    {
        parent::build($container);
    }
}
