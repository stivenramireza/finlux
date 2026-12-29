import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import { DataApiError } from './data-api.error.js';

/** Maps a {@link DataApiError} kind to a safe, non-disclosing HTTP response. */
function statusFor(kind: DataApiError['kind']): {
  status: number;
  message: string;
} {
  switch (kind) {
    case 'not-found':
      // Not-owned ≡ non-existent (RLS). Never discloses another user's data.
      return { status: HttpStatus.NOT_FOUND, message: 'Not found' };
    case 'invalid-field':
      return { status: HttpStatus.BAD_REQUEST, message: 'Invalid request' };
    case 'session-expired':
      return {
        status: HttpStatus.UNAUTHORIZED,
        message: 'Your session has expired',
      };
    case 'service-unavailable':
    default:
      return {
        status: HttpStatus.BAD_GATEWAY,
        message: 'The data service is temporarily unavailable',
      };
  }
}

/**
 * Translates a {@link DataApiError} raised by the Data API client into a clean
 * HTTP response. Keeps the non-disclosing posture (not-owned ≡ 404) and never
 * leaks upstream internals, the token, or request bodies.
 */
@Catch(DataApiError)
export class DataApiExceptionFilter implements ExceptionFilter {
  catch(exception: DataApiError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, message } = statusFor(exception.kind);
    response.status(status).json({ statusCode: status, message });
  }
}
