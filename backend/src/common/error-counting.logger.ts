import { ConsoleLogger } from '@nestjs/common';

/** Longer than GitHub can plausibly delay the scheduled check that reads the count (ADR-0246). */
export const ERROR_WINDOW_MS = 3 * 60 * 60 * 1000;

/**
 * The app's logger, which also remembers WHEN it logged an error, so `/health/errors` can say
 * how many. Every `Logger.error` in the backend passes through here, so logging at `error` is
 * what makes something worth waking the owner for; anything expected belongs at `warn`.
 */
export class ErrorCountingLogger extends ConsoleLogger {
  private times: number[] = [];

  override error(message: unknown, ...rest: unknown[]): void {
    this.times = [...this.recent(), Date.now()];
    super.error(message, ...rest);
  }

  recentErrorCount(): number {
    return this.recent().length;
  }

  private recent(): number[] {
    const since = Date.now() - ERROR_WINDOW_MS;
    return this.times.filter((time) => time > since);
  }
}

/** One per process, handed to Nest in `main.ts` and read by the health controller. */
export const appLogger = new ErrorCountingLogger();
