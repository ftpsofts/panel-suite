<?php

declare(strict_types=1);

namespace PanelSuite\Core\Protocol;

use RuntimeException;

/**
 * Halts an action mid-execution while preserving its mounted modal open for user correction (PS-ACTIONS-001).
 */
final class ActionHaltException extends RuntimeException
{
    /** @param array<string, list<string>> $validationErrors */
    public function __construct(
        string $message = 'Action halted.',
        public readonly array $validationErrors = [],
    ) {
        parent::__construct($message);
    }
}
