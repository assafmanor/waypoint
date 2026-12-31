import 'reflect-metadata';
import { existsSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { AppModule } from './app.module';
import { SyncGateway } from './sync/sync.gateway';
import { DEFAULT_FRONTEND_URL, FRONTEND_URL } from './common/env';
import { AllExceptionsFilter, STATIC_ROOT } from './common/all-exceptions.filter';
import { SpaShellService } from './spa/spa-shell.service';
import { appLogger } from './common/error-counting.logger';
import { canonicalHostMiddleware } from './common/canonical-host';
import { setStaticCacheHeaders } from './common/static-cache';
import { ConfigValidationError, validateConfig } from './common/validate-config';

async function bootstrap() {
  // Fail fast on a misconfigured deploy (B-04) before doing anything else — never
  // boot "healthy" only to fail at the first login/upload, and never run the
  // DEV_AUTH bypass in production.
  try {
    validateConfig();
  } catch (err) {
    if (err instanceof ConfigValidationError) {
      console.error(`Refusing to start.\n${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: appLogger,
  });
  // Graceful shutdown (B-08): let Nest run OnModuleDestroy/OnApplicationShutdown on
  // SIGTERM/SIGINT — Prisma disconnects cleanly and the WS server closes on deploy,
  // instead of in-flight requests/frames being cut mid-transaction.
  app.enableShutdownHooks();
  // Needed for the refresh-token cookie to survive the dev-only cross-origin
  // gap (:5173 → :3000); no-op in prod, which is single-origin (ADR-0020).
  app.enableCors({ origin: process.env[FRONTEND_URL] ?? DEFAULT_FRONTEND_URL, credentials: true });

  // Trust exactly one proxy hop (Railway's) in production so rate limiting (B-10)
  // keys on the real client IP via X-Forwarded-For — but never trust XFF in dev,
  // where it'd let a client spoof its IP.
  if (process.env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
    // One host serves the app; `www.` (or the leftover *.up.railway.app) is sent there
    // with its path intact, before routing, static assets or auth (ADR-0169). Dev is
    // excluded because there FRONTEND_URL names the *other* origin.
    app.use(canonicalHostMiddleware(process.env[FRONTEND_URL]));
  }

  // No other site may show Travelive in a frame: a page laid over ours could have somebody
  // press "allow" on the assistant permission page without seeing it (ADR-0245).
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    next();
  });

  // Raw `ws` upgrade handling for WS /trips/:tripId/stream (sync-and-offline.md).
  app.get(SyncGateway).attach(app.getHttpServer() as HttpServer);

  const document = cleanupOpenApiDoc(
    SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('Waypoint API').setVersion('1').addBearerAuth().build(),
    ),
  ); // ADR-0023: fixes up refs/nullability for the zod-derived (createZodDto) schemas
  SwaggerModule.setup('api/docs', app, document);

  // One global filter for the whole app: the documented error envelope (B-05),
  // and — in production, where the built PWA exists — the SPA shell fallback for
  // browser navigations. Passing the index path only when it exists keeps the
  // fallback off in dev/test (JSON for everything).
  const spaAvailable = existsSync(STATIC_ROOT);
  if (spaAvailable) {
    // **`index: false`, and without it ADR-0220 does not work at all.** `express.static`
    // answers a request for `/` with `public/index.html` itself, before the router is ever
    // reached — so `SpaShellController.home` would never run and the homepage would be the
    // one shared URL with no preview tags. Every other file it serves is unaffected.
    app.useStaticAssets(STATIC_ROOT, { index: false, setHeaders: setStaticCacheHeaders });
  }
  app.useGlobalFilters(
    new AllExceptionsFilter(spaAvailable ? app.get(SpaShellService) : undefined),
  );

  const port = process.env.PORT ? Number(process.env.PORT) : 3000;
  await app.listen(port);
  console.log(`Waypoint API listening on http://localhost:${port}`);
}

void bootstrap();
