export class AppError extends Error {
  constructor(
    public code: string,
    public statusCode: number,
    message: string,
    public details?: Record<string, any>
  ) {
    super(message);
    this.name = 'AppError';
    Error.captureStackTrace(this, this.constructor);
  }
}

export function badRequest(code: string, message: string, details?: Record<string, any>): AppError {
  return new AppError(code, 400, message, details);
}

export function unauth(code: string, message = 'Unauthorized', details?: Record<string, any>): AppError {
  return new AppError(code, 401, message, details);
}

export function forbidden(message = 'Forbidden', details?: Record<string, any>): AppError {
  return new AppError('FORBIDDEN', 403, message, details);
}

export function notFound(code: string, message: string, details?: Record<string, any>): AppError {
  return new AppError(code, 404, message, details);
}

export function conflict(code: string, message: string, details?: Record<string, any>): AppError {
  return new AppError(code, 409, message, details);
}

export function unprocessable(code: string, message: string, details?: Record<string, any>): AppError {
  return new AppError(code, 422, message, details);
}

export function rateLimit(message = 'Rate limited', details?: Record<string, any>): AppError {
  return new AppError('RATE_LIMITED', 429, message, details);
}

export function internal(message = 'Internal server error', details?: Record<string, any>): AppError {
  return new AppError('INTERNAL', 500, message, details);
}
