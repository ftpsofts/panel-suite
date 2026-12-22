from __future__ import annotations

from dataclasses import dataclass, field


ERROR_STATUS_MAP: dict[str, tuple[int, bool]] = {
    "UNAUTHENTICATED": (401, False),
    "FORBIDDEN": (403, False),
    "NOT_FOUND": (404, False),
    "VALIDATION_FAILED": (422, False),
    "REVISION_CONFLICT": (409, True),
    "STALE_INSTANCE": (410, False),
    "INVALID_PAYLOAD": (400, False),
    "IDEMPOTENCY_CONFLICT": (409, True),
    "IDEMPOTENCY_PAYLOAD_MISMATCH": (422, False),
    "PAYLOAD_TOO_LARGE": (413, False),
    "CAPABILITY_MISSING": (501, False),
    "SERVICE_UNAVAILABLE": (503, True),
    "STALE_FENCING_TOKEN": (409, False),
    "RATE_LIMITED": (429, True),
    "INTERNAL_ERROR": (500, True),
}


@dataclass
class ProtocolException(Exception):
    error_code: str
    message: str
    validation_errors: dict[str, list[str]] = field(default_factory=dict)

    def __post_init__(self) -> None:
        super().__init__(self.message)
        status, retry = ERROR_STATUS_MAP.get(self.error_code, (400, False))
        self.http_status: int = status
        self.retryable: bool = retry


class ActionHaltException(Exception):
    """Raised cleanly by action hooks to abort further execution without error."""


class ActionCancelException(Exception):
    """Raised cleanly when cancelling a multi-step/modal action."""
