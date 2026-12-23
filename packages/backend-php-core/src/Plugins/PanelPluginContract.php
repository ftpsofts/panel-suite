<?php

declare(strict_types=1);

namespace PanelSuite\Core\Plugins;

/**
 * Versioned public PHP plugin contract (PS-DX-001).
 */
interface PanelPluginContract
{
    public const string SDK_VERSION = '1.0.0';

    public function manifest(): PluginManifest;

    public function register(PluginRegistrationContext $context): void;

    public function teardown(): void;
}
