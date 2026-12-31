import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module';
import { signAccessToken } from '../auth/token.util';
import { ASSISTANT_ACCESS, DEV_AUTH } from '../common/env';

// Boots the real app: the claim is about the global guards as much as about this route.
describe('/mcp', () => {
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    await app.listen(0);
    url = `${await app.getUrl()}/mcp`;
  });
  afterAll(() => app.close());
  afterEach(() => vi.unstubAllEnvs());

  const appToken = () => signAccessToken({ sub: 'u-assaf', email: 'assaf@example.com' });

  it('does not exist while the switch is off or missing', async () => {
    for (const value of [undefined, 'off', 'nonsense']) {
      vi.stubEnv(ASSISTANT_ACCESS, value);
      expect((await fetch(url, { method: 'POST' })).status).toBe(404);
    }
  });

  it.each(['GET', 'POST', 'DELETE'])(
    'refuses %s, even with an app token or DEV_AUTH',
    async (method) => {
      vi.stubEnv(ASSISTANT_ACCESS, 'bookings');
      vi.stubEnv(DEV_AUTH, '1');
      for (const headers of [{}, { authorization: `Bearer ${appToken()}` }]) {
        const res = await fetch(url, { method, headers });
        expect(res.status).toBe(401);
        expect(res.headers.get('www-authenticate')).toMatch(/^Bearer .*resource_metadata=/);
      }
    },
  );
});
