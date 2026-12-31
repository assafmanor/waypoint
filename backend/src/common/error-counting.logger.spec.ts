import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_WINDOW_MS, ErrorCountingLogger } from './error-counting.logger';

describe('ErrorCountingLogger', () => {
  let logger: ErrorCountingLogger;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    logger = new ErrorCountingLogger();
    Logger.overrideLogger(logger);
  });
  afterEach(() => {
    Logger.overrideLogger(['log', 'error', 'warn']);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('counts an error logged through any service’s own Logger, and only errors', () => {
    const service = new Logger('SomeService');
    service.error('broke', new Error('x'));
    service.warn('expected');
    service.log('fine');
    expect(logger.recentErrorCount()).toBe(1);
  });

  it('still prints it', () => {
    new Logger('SomeService').error('broke');
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('broke'));
  });

  it('forgets an error once the window has passed', () => {
    new Logger('SomeService').error('broke');
    vi.advanceTimersByTime(ERROR_WINDOW_MS - 1);
    expect(logger.recentErrorCount()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(logger.recentErrorCount()).toBe(0);
  });
});
