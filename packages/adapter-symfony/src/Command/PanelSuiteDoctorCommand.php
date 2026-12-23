<?php

declare(strict_types=1);

namespace PanelSuite\Symfony\Command;

use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * Framework-native Symfony Console command inspecting Panel Suite runtime and extensions.
 */
#[AsCommand(name: 'panel-suite:doctor', description: 'Inspect Symfony + Panel Suite runtime diagnostics without leaking secrets.')]
final class PanelSuiteDoctorCommand extends Command
{
    public function __construct(
        private readonly string $projectDir = '',
    ) {
        parent::__construct();
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $payload = [
            'framework' => 'symfony',
            'php_version' => PHP_VERSION,
            'extensions' => [
                'pdo_sqlite' => extension_loaded('pdo_sqlite'),
                'openswoole' => extension_loaded('openswoole'),
            ],
            'config_present' => $this->projectDir !== '' && file_exists($this->projectDir . '/config/panel-suite.json'),
        ];
        $output->writeln((string) json_encode($payload, JSON_PRETTY_PRINT));

        return Command::SUCCESS;
    }
}
