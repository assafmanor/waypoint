import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ZodSerializerInterceptor } from 'nestjs-zod';
import { AssistantModule } from './assistant/assistant.module';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { BookingImportModule } from './booking-import/booking-import.module';
import { BookingsModule } from './bookings/bookings.module';
import { CalendarModule } from './calendar/calendar.module';
import { DocumentsModule } from './documents/documents.module';
import { MapModule } from './map/map.module';
import { EnrichmentModule } from './enrichment/enrichment.module';
import { FxModule } from './fx/fx.module';
import { WeatherModule } from './weather/weather.module';
import { EventsModule } from './events/events.module';
import { HealthController } from './health/health.controller';
import { MaybeItemsModule } from './maybe-items/maybe-items.module';
import { NotesModule } from './notes/notes.module';
import { NotificationsModule } from './notifications/notifications.module';
import { DbBackupModule } from './db-backup/db-backup.module';
import { KeyRotationModule } from './key-rotation/key-rotation.module';
import { TasksModule } from './tasks/tasks.module';
import { DocumentAttachmentsModule } from './document-attachments/document-attachments.module';
import { TravelModesModule } from './travel-modes/travel-modes.module';
import { PlacesModule } from './places/places.module';
import { PrismaModule } from './prisma/prisma.module';
import { RoutingModule } from './routing/routing.module';
import { SharingModule } from './sharing/sharing.module';
import { SpaModule } from './spa/spa.module';
import { SyncModule } from './sync/sync.module';
import { TripsModule } from './trips/trips.module';

@Module({
  imports: [
    // Repo-root .env per the CLAUDE.md quickstart; backend/.env wins when present.
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env', '../.env'] }),
    // Abuse resistance (backend-review B-10). One generous per-IP `default` policy
    // covers the whole app so an offline client flushing a queued burst on reconnect
    // isn't 429'd; the abuse targets (auth/refresh, join, invite-preview) tighten it
    // per-route with @Throttle. In-memory storage — single-instance by design
    // (ADR-0019); a future multi-instance deploy would swap in a shared store.
    ThrottlerModule.forRoot({ throttlers: [{ name: 'default', ttl: 60_000, limit: 300 }] }),
    PrismaModule,
    AuthModule,
    TripsModule,
    SyncModule,
    EventsModule,
    BookingsModule,
    BookingImportModule,
    MaybeItemsModule,
    NotesModule,
    TasksModule,
    DocumentAttachmentsModule,
    TravelModesModule,
    PlacesModule,
    DocumentsModule,
    MapModule,
    RoutingModule,
    SharingModule,
    CalendarModule,
    AssistantModule,
    // The PWA shell and the link-preview tags on it (ADR-0220). After `SharingModule` and
    // `TripsModule` because it imports both, and its routes (`/`, `/join/:code`, `/s/:code`)
    // are app paths rather than API ones.
    SpaModule,
    // Out-of-band and route-less in Phase 1 (ADR-0166 §6): registered so it is proven to
    // construct, called by nothing yet.
    EnrichmentModule,
    FxModule,
    WeatherModule,
    NotificationsModule,
    KeyRotationModule,
    DbBackupModule,
  ],
  controllers: [HealthController],
  providers: [
    // Rate limit by IP before anything else (B-10).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // ADR-0020: every route needs a Bearer access JWT unless marked @Public().
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // ADR-0023: validates/strips responses against each route's @ZodSerializerDto schema.
    { provide: APP_INTERCEPTOR, useClass: ZodSerializerInterceptor },
  ],
})
export class AppModule {}
