<?php

declare(strict_types=1);

namespace PanelSuite\Core\Protocol;

use RuntimeException;

final class ProtocolException extends RuntimeException
{
    /**
     * @param  array<string, list<string>>  $validationErrors
     */
    public function __construct(
        public readonly ErrorCode $errorCode,
        string $message,
        public readonly array $validationErrors = [],
    ) {
        parent::__construct($message);
    }
}
