<?php

declare(strict_types=1);

namespace PanelSuite\Core\Protocol;

enum ErrorCode: string
{
    case UNAUTHENTICATED = 'UNAUTHENTICATED';
    case FORBIDDEN = 'FORBIDDEN';
    case NOT_FOUND = 'NOT_FOUND';
    case VALIDATION_FAILED = 'VALIDATION_FAILED';
    case REVISION_CONFLICT = 'REVISION_CONFLICT';
    case SCHEMA_VERSION_STALE = 'SCHEMA_VERSION_STALE';
    case IDEMPOTENCY_PAYLOAD_MISMATCH = 'IDEMPOTENCY_PAYLOAD_MISMATCH';
    case STALE_FENCING_TOKEN = 'STALE_FENCING_TOKEN';
    case CAPABILITY_UNSUPPORTED = 'CAPABILITY_UNSUPPORTED';
    case INVALID_PAYLOAD = 'INVALID_PAYLOAD';
    case RATE_LIMITED = 'RATE_LIMITED';
    case STATE_STORE_UNAVAILABLE = 'STATE_STORE_UNAVAILABLE';
    case SERVICE_UNAVAILABLE = 'SERVICE_UNAVAILABLE';
    case INTERNAL_ERROR = 'INTERNAL_ERROR';

    public function httpStatus(): int
    {
        return match ($this) {
            self::UNAUTHENTICATED => 401,
            self::FORBIDDEN => 403,
            self::NOT_FOUND => 404,
            self::VALIDATION_FAILED, self::INVALID_PAYLOAD => 400,
            self::REVISION_CONFLICT, self::SCHEMA_VERSION_STALE, self::IDEMPOTENCY_PAYLOAD_MISMATCH, self::STALE_FENCING_TOKEN => 409,
            self::CAPABILITY_UNSUPPORTED => 422,
            self::RATE_LIMITED => 429,
            self::STATE_STORE_UNAVAILABLE, self::SERVICE_UNAVAILABLE => 503,
            self::INTERNAL_ERROR => 500,
        };
    }

    public function isRetryable(): bool
    {
        return in_array($this, [
            self::REVISION_CONFLICT,
            self::RATE_LIMITED,
            self::STATE_STORE_UNAVAILABLE,
            self::SERVICE_UNAVAILABLE,
        ], true);
    }
}
