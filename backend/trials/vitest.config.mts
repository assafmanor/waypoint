import { mergeConfig } from 'vitest/config';
import base from '../vitest.config.ts';

// Trials call a paid model, so `pnpm test` never picks them up: run them by name.
export default mergeConfig(base, {
  test: { include: ['trials/**/*.trial.ts'], testTimeout: 900_000, hookTimeout: 120_000 },
});
