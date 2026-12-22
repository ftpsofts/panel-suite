<?php

declare(strict_types=1);

namespace PanelSuite\Core\Contracts;

/**
 * Versioned persistence adapter capability manifest (ADR-0004).
 */
final readonly class PersistenceCapabilities
{
    /**
     * @param  array<string, bool>  $operations
     * @param  array<string, bool>  $transactions
     */
    public function __construct(
        public string $adapterId,
        public string $adapterVersion,
        public string $tier,
        public array $operations,
        public array $transactions,
        public string $nullSortOrder = 'driver_default',
        public string $collationSensitivity = 'case_insensitive',
        public bool $nativeEscapeHatchSupported = false,
    ) {}

    public function supports(string $capabilityPath): bool
    {
        if (str_starts_with($capabilityPath, 'persistence.operations.')) {
            $flag = substr($capabilityPath, strlen('persistence.operations.'));

            return $this->operations[$flag] ?? false;
        }
        if (str_starts_with($capabilityPath, 'persistence.transactions.')) {
            $flag = substr($capabilityPath, strlen('persistence.transactions.'));

            return $this->transactions[$flag] ?? false;
        }

        return false;
    }

    /**
     * @return array<string, mixed>
     */
    public function toArray(): array
    {
        return [
            'adapter_id' => $this->adapterId,
            'adapter_version' => $this->adapterVersion,
            'tier' => $this->tier,
            'operations' => $this->operations,
            'transactions' => $this->transactions,
            'null_and_collation' => [
                'null_sort_order' => $this->nullSortOrder,
                'collation_sensitivity' => $this->collationSensitivity,
            ],
            'native_escape_hatch' => [
                'supported' => $this->nativeEscapeHatchSupported,
                'portable' => false,
            ],
        ];
    }
}
