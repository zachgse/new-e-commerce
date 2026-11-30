/** Errors the client may see (message is safe). Anything else is "unexpected". */
export type FieldErrors = Record<string, string>;

export class AppError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Please log in to continue.") {
    super("UNAUTHORIZED", message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "You do not have permission to do that.") {
    super("FORBIDDEN", message);
  }
}

export class ValidationError extends AppError {
  readonly fieldErrors: FieldErrors;
  constructor(message = "Please check the highlighted fields.", fieldErrors: FieldErrors = {}) {
    super("VALIDATION", message);
    this.fieldErrors = fieldErrors;
  }
}

export class NotFoundError extends AppError {
  constructor(message = "We could not find what you were looking for.") {
    super("NOT_FOUND", message);
  }
}

export class ConflictError extends AppError {
  constructor(message = "That conflicts with the current state. Please refresh and try again.") {
    super("CONFLICT", message);
  }
}

export class RateLimitedError extends AppError {
  constructor(message = "Too many attempts. Please try again later.") {
    super("RATE_LIMITED", message);
  }
}
