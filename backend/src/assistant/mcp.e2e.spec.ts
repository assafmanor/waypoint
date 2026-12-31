import 'reflect-metadata';
import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module';
import { signAccessToken } from '../auth/token.util';
import { ASSISTANT_ACCESS, ASSISTANT_LIMIT_PER_MIN, DEV_AUTH } from '../common/env';
import { AssistantAuthGuard } from './assistant-auth.guard';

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
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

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

  describe('once sign-in lets a connection through', () => {
    const connect = (userId: string, permissions = ['read']) =>
      vi
        .spyOn(AssistantAuthGuard.prototype, 'canActivate')
        .mockImplementation(async (context: ExecutionContext) => {
          context.switchToHttp().getRequest().assistantConnection = {
            id: 'c',
            name: 'Testbot',
            userId,
            permissions,
            allTrips: true,
            tripIds: [],
            secretsAllowed: false,
          };
          return true;
        });
    const post = (body: unknown) =>
      fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(body),
      });
    const rpc = async (method: string, params: Record<string, unknown> = {}) => {
      const text = await (await post({ jsonrpc: '2.0', id: 1, method, params })).text();
      const data = /^data: (.*)$/m.exec(text)?.[1] ?? text; // older assistants get a stream
      return JSON.parse(data).result;
    };

    it('lists the read tools, and only to a connection that may read', async () => {
      vi.stubEnv(ASSISTANT_ACCESS, 'read');
      connect('u-assaf');
      const { tools } = await rpc('tools/list');
      expect(tools.map((tool: { name: string }) => tool.name)).toEqual([
        'list_trips',
        'get_trip',
        'get_day',
        'search_trip',
        'list_bookings',
        'recent_changes',
      ]);
      for (const tool of tools) expect(tool.annotations.readOnlyHint).toBe(true);

      connect('u-assaf', []);
      expect((await rpc('tools/list')).tools).toEqual([]);
      connect('u-assaf');
      vi.stubEnv(ASSISTANT_ACCESS, 'off');
      expect((await rpc('tools/list')).tools).toEqual([]);
    });

    it('answers a question about the seeded trip', async () => {
      vi.stubEnv(ASSISTANT_ACCESS, 'read');
      connect('u-assaf');
      const params = { name: 'get_day', arguments: { trip: 'trip-japan-26' } };
      const { content, isError } = await rpc('tools/call', params);
      expect(isError).toBeFalsy();
      expect(JSON.parse(content[0].text)).toMatchObject({ trip: { id: 'trip-japan-26' } });
    });

    it('limits each person, not the address they share', async () => {
      vi.stubEnv(ASSISTANT_ACCESS, 'read');
      vi.stubEnv(ASSISTANT_LIMIT_PER_MIN, '2');
      const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
      const statuses = async () => {
        const seen = [];
        for (let i = 0; i < 3; i++) seen.push((await post(ping)).status);
        return seen;
      };
      connect('limit-a');
      expect(await statuses()).toEqual([200, 200, 429]);
      connect('limit-b');
      expect((await post([ping, ping])).status).toBe(400); // a batch would count once
      expect(await statuses()).toEqual([200, 429, 429]);
    });
  });
});
