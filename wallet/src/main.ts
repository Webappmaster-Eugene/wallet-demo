import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './common/filters/http-exception.filter';
import { loadAppConfig } from './config/app.config';
import { MAX_REQUEST_BODY_SIZE } from './common/constants';
import { NestExpressApplication } from '@nestjs/platform-express';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const config = loadAppConfig();

  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // ── Security headers (OWASP) ──────────────────────────────────────────
  app.use(helmet());

  // ── CORS — restrict in production, allow all in dev ───────────────────
  app.enableCors({
    origin: process.env.CORS_ORIGIN || '*',
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type'],
    maxAge: 86400,
  });

  // ── Request body size limit (anti-abuse) ──────────────────────────────
  app.useBodyParser('json', { limit: MAX_REQUEST_BODY_SIZE });

  // ── Input validation (OWASP: injection prevention) ────────────────────
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );

  app.useGlobalFilters(new GlobalExceptionFilter());

  // ── Disable X-Powered-By header (information disclosure) ──────────────
  app.disable('x-powered-by');

  app.enableShutdownHooks();

  await app.listen(config.port);
  logger.log(`Wallet service listening on port ${config.port}`);
}

bootstrap();
