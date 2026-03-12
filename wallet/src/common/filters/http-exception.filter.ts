import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { Response } from 'express';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    // Rate limit exceeded (anti-abuse)
    if (exception instanceof ThrottlerException) {
      response.status(HttpStatus.TOO_MANY_REQUESTS).json({
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests. Please try again later.',
        },
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();

      // If body already has our { error: { code, message } } shape, pass through
      if (typeof body === 'object' && body !== null && 'error' in body) {
        response.status(status).json(body);
        return;
      }

      // class-validator errors (from ValidationPipe)
      if (typeof body === 'object' && body !== null && 'message' in body) {
        const messages = (body as any).message;
        response.status(status).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: Array.isArray(messages) ? messages.join('; ') : String(messages),
          },
        });
        return;
      }

      response.status(status).json({
        error: {
          code: 'HTTP_ERROR',
          message: exception.message,
        },
      });
      return;
    }

    // Never leak internal error details to the client (OWASP A09:2021)
    this.logger.error('Unhandled exception', exception instanceof Error ? exception.stack : exception);

    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    });
  }
}
