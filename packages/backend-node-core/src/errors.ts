export type ErrorCodeValue =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_FAILED'
  | 'REVISION_CONFLICT'
  | 'SCHEMA_VERSION_STALE'
  | 'IDEMPOTENCY_PAYLOAD_MISMATCH'
  | 'STALE_FENCING_TOKEN'
  | 'CAPABILITY_UNSUPPORTED'
  | 'INVALID_PAYLOAD'
  | 'RATE_LIMITED'
  | 'STATE_STORE_UNAVAILABLE'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export function httpStatusForError(code: ErrorCodeValue): number {
  switch (code) {
    case 'UNAUTHENTICATED':
      return 401;
    case 'FORBIDDEN':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'VALIDATION_FAILED':
    case 'CAPABILITY_UNSUPPORTED':
      return 422;
    case 'REVISION_CONFLICT':
    case 'SCHEMA_VERSION_STALE':
    case 'IDEMPOTENCY_PAYLOAD_MISMATCH':
    case 'STALE_FENCING_TOKEN':
      return 409;
    case 'INVALID_PAYLOAD':
      return 400;
    case 'RATE_LIMITED':
      return 429;
    case 'STATE_STORE_UNAVAILABLE':
    case 'SERVICE_UNAVAILABLE':
      return 503;
    case 'INTERNAL_ERROR':
      return 500;
  }
}

export function isRetryableError(code: ErrorCodeValue): boolean {
  return (
    code === 'REVISION_CONFLICT' ||
    code === 'RATE_LIMITED' ||
    code === 'STATE_STORE_UNAVAILABLE' ||
    code === 'SERVICE_UNAVAILABLE'
  );
}

export class ProtocolException extends Error {
  public readonly errorCode: ErrorCodeValue;

  constructor(errorCode: ErrorCodeValue, message: string) {
    super(message);
    this.name = 'ProtocolException';
    this.errorCode = errorCode;
  }

  public get httpStatus(): number {
    return httpStatusForError(this.errorCode);
  }

  public get retryable(): boolean {
    return isRetryableError(this.errorCode);
  }
}

export class ActionHaltException extends Error {
  public readonly validationErrors: Record<string, string[]>;

  constructor(message = 'Action halted.', validationErrors: Record<string, string[]> = {}) {
    super(message);
    this.name = 'ActionHaltException';
    this.validationErrors = validationErrors;
  }
}

export class ActionCancelException extends Error {
  constructor(message = 'Action cancelled.') {
    super(message);
    this.name = 'ActionCancelException';
  }
}
