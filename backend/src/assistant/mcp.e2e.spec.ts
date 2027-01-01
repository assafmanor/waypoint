import 'reflect-metadata';
import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalViewSchema } from '@waypoint/shared';
import { AppModule } from '../app.module';
import { signAccessToken } from '../auth/token.util';
import { ASK_FIRST } from './write/inputs';
import { ASSISTANT_ACCESS, ASSISTANT_LIMIT_PER_MIN, DEV_AUTH } from '../common/env';
import { PrismaService } from '../prisma/prisma.service';
import { AssistantAuthGuard } from './assistant-auth.guard';
import { BOOKINGS_CARD } from './cards/bookings-card';
import { DAY_CARD } from './cards/day-card';
import { DOCUMENTS_CARD } from './cards/document-cards';
import { MAP_CARD } from './cards/map-card';
import { TRIP_CARD } from './cards/trip-card';
import { ASSISTANT_SKILLS } from './skills/skills';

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
            documentNamesAllowed: true,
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
        'show_day',
        'show_trip',
        'search_trip',
        'list_bookings',
        'show_bookings',
        'show_map',
        'recent_changes',
        'list_documents',
        'show_documents',
      ]);
      for (const tool of tools) expect(tool.annotations.readOnlyHint).toBe(true);

      connect('u-assaf', []);
      expect((await rpc('tools/list')).tools).toEqual([]);
      connect('u-assaf');
      vi.stubEnv(ASSISTANT_ACCESS, 'off');
      expect((await rpc('tools/list')).tools).toEqual([]);
    });

    it('tells an assistant to propose first in every tool that saves a list at once', async () => {
      vi.stubEnv(ASSISTANT_ACCESS, 'plans');
      connect('u-assaf', ['read', 'plans']);
      const { tools } = await rpc('tools/list');
      type Listed = {
        name: string;
        description: string;
        inputSchema: { properties: Record<string, { type?: string }> };
      };
      const lists = (tools as Listed[]).filter(({ inputSchema }) =>
        Object.values(inputSchema.properties).some(({ type }) => type === 'array'),
      );
      expect(lists.length).toBeGreaterThan(0);
      for (const { name, description } of lists) expect(description, name).toContain(ASK_FIRST);
    });

    it('answers a question about the seeded trip', async () => {
      vi.stubEnv(ASSISTANT_ACCESS, 'read');
      connect('u-assaf');
      const params = { name: 'get_day', arguments: { trip: 'trip-japan-26' } };
      const { content, isError } = await rpc('tools/call', params);
      expect(isError).toBeFalsy();
      expect(JSON.parse(content[0].text)).toMatchObject({ trip: { id: 'trip-japan-26' } });
    });

    /** On the 2026-07-28 standard: skills exist only there, and so does saying on every request
     *  what the assistant's app can do. */
    const modern = async (
      method: string,
      params: Record<string, unknown> = {},
      capabilities: object = {},
    ) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2026-07-28',
          'mcp-method': method,
          ...((params.uri ?? params.name) !== undefined && {
            'mcp-name': String(params.uri ?? params.name),
          }),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              'io.modelcontextprotocol/protocolVersion': '2026-07-28',
              'io.modelcontextprotocol/clientInfo': { name: 'Testbot', version: '1' },
              'io.modelcontextprotocol/clientCapabilities': capabilities,
            },
          },
        }),
      });
      const text = await res.text();
      return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text);
    };

    describe('the cards', () => {
      const params = { name: 'show_day', arguments: { trip: 'trip-japan-26' } };

      it('are named by their own tools alone, and served whole', async () => {
        vi.stubEnv(ASSISTANT_ACCESS, 'read');
        connect('u-assaf');
        const { tools } = await rpc('tools/list');
        const drawn = tools.filter((tool: { _meta?: object }) => tool._meta);
        const cards = {
          show_day: DAY_CARD,
          show_trip: TRIP_CARD,
          show_bookings: BOOKINGS_CARD,
          show_map: MAP_CARD,
          show_documents: DOCUMENTS_CARD,
        };
        expect(drawn.map((tool: { name: string }) => tool.name)).toEqual(Object.keys(cards));
        for (const { name, _meta } of drawn) {
          const { uri, html } = cards[name as keyof typeof cards];
          expect(_meta.ui).toEqual({ resourceUri: uri, visibility: ['model'] });
          expect((await rpc('resources/read', { uri })).contents).toEqual([
            {
              uri,
              mimeType: 'text/html;profile=mcp-app',
              text: html,
              _meta: { ui: { prefersBorder: false } },
            },
          ]);
        }
      });

      it('hands a map’s picture to the card beside the answer, not in it', async () => {
        vi.stubEnv(ASSISTANT_ACCESS, 'read');
        connect('u-assaf');
        const { content, _meta } = await rpc('tools/call', { ...params, name: 'show_map' });
        expect(_meta['travelive.app/card'].pins.length).toBeGreaterThan(0);
        expect(content[0].text).not.toContain('"pins"');
      });

      it('leaves the whole day in the answer, and says it was seen only where it was', async () => {
        vi.stubEnv(ASSISTANT_ACCESS, 'read');
        connect('u-assaf');
        const shown = JSON.parse((await rpc('tools/call', params)).content[0].text);
        const read = JSON.parse(
          (await rpc('tools/call', { ...params, name: 'get_day' })).content[0].text,
        );
        const { openInTravelive, ...day } = shown;
        expect(day).toEqual(read);
        expect(openInTravelive).toContain(`/?trip=trip-japan-26&tab=days&day=${day.date}`);

        const capabilities = {
          extensions: {
            'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
          },
        };
        for (const [declared, card] of [
          [capabilities, DAY_CARD.seen],
          [{}, undefined],
        ] as const) {
          const { result } = await modern('tools/call', params, declared);
          expect(JSON.parse(result.content[0].text).card).toBe(card);
        }
      });
    });

    describe('skills', () => {
      const listed = async () =>
        (await modern('skills/list')).result.skills.map(
          (skill: { frontmatter: { name: string } }) => skill.frontmatter.name,
        );

      it.each([
        ['off', ['read', 'plans', 'bookings'], []],
        ['read', ['read', 'plans', 'bookings'], ['check-trip']],
        ['plans', ['read', 'plans', 'bookings'], ['check-trip', 'fill-free-time', 'plan-a-day']],
        ['bookings', ['read'], ['check-trip']],
        ['bookings', ['plans', 'bookings'], []],
        [
          'bookings',
          ['read', 'plans', 'bookings'],
          ['add-booking-from-email', 'check-trip', 'fill-free-time', 'plan-a-day'],
        ],
      ])('with access %s and permissions %j, offers %j', async (access, permissions, names) => {
        vi.stubEnv(ASSISTANT_ACCESS, access);
        connect('u-assaf', permissions);
        expect(await listed()).toEqual(names);
      });

      it('serves a skill whole, and one that is not offered not at all', async () => {
        vi.stubEnv(ASSISTANT_ACCESS, 'plans');
        connect('u-assaf', ['read', 'plans', 'bookings']);
        const { capabilities } = (await modern('server/discover')).result;
        expect(capabilities.resources).toBeDefined();
        expect(capabilities.extensions).toHaveProperty(['io.modelcontextprotocol/skills']);

        const uri = 'skill://plan-a-day/SKILL.md';
        expect((await modern('skills/get', { uri })).result.skill.uri).toBe(uri);
        const { contents } = (await modern('resources/read', { uri })).result;
        expect(contents[0].text).toBe(ASSISTANT_SKILLS['plan-a-day'].text);

        const refused = { uri: 'skill://add-booking-from-email/SKILL.md' };
        for (const method of ['skills/get', 'resources/read']) {
          expect((await modern(method, refused)).error.code).toBe(-32602);
        }
      });
    });

    describe('a change to a booking', () => {
      const prisma = new PrismaService();
      const booking = { id: 'mcp-e2e-booking', tripId: 'trip-japan-26' };
      const change = {
        name: 'change_bookings',
        arguments: {
          trip: booking.tripId,
          changes: [{ bookingId: booking.id, provider: 'Agoda' }],
        },
      };
      const provider = async () =>
        (await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).provider;
      /** As an assistant on the 2026-07-28 standard sends it, with what it can do each time. */
      const modern = async (params: Record<string, unknown>, capabilities: object) => {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-protocol-version': '2026-07-28',
            'mcp-method': 'tools/call',
            'mcp-name': change.name,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              ...params,
              _meta: {
                'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                'io.modelcontextprotocol/clientInfo': { name: 'Testbot', version: '1' },
                'io.modelcontextprotocol/clientCapabilities': capabilities,
              },
            },
          }),
        });
        const text = await res.text();
        const body = JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text);
        expect(body.error, text).toBeUndefined();
        return body.result;
      };
      const said = (result: { content: { text: string }[] }) => JSON.parse(result.content[0].text);

      beforeEach(async () => {
        vi.stubEnv(ASSISTANT_ACCESS, 'bookings');
        await prisma.assistantConnection.create({
          data: { id: 'c', userId: 'u-assaf', clientId: 't', name: 'Testbot', allTrips: true },
        });
        await prisma.booking.create({
          data: { ...booking, type: 'hotel', title: 'E2E', provider: 'Old', updatedBy: 'u-assaf' },
        });
        connect('u-assaf', ['read', 'plans', 'bookings']);
      });
      afterEach(async () => {
        await prisma.booking.deleteMany({ where: { id: booking.id } });
        await prisma.pendingApproval.deleteMany({ where: { connectionId: 'c' } });
        await prisma.assistantRequest.deleteMany({ where: { connectionId: 'c' } });
        await prisma.assistantConnection.deleteMany({ where: { id: 'c' } });
      });
      afterAll(() => prisma.$disconnect());

      it.each([
        ['approve', 'approved', 'Agoda'],
        ['decline', 'declined', 'Old'],
      ])('asks in the chat, and an answer of %s is final', async (answer, status, saved) => {
        const asked = await modern(change, { elicitation: { form: {} } });
        expect(asked).toMatchObject({
          resultType: 'input_required',
          inputRequests: { approval: { method: 'elicitation/create' } },
        });
        expect(asked.inputRequests.approval.params.message).toContain('Agoda');
        expect(await provider()).toBe('Old');

        const { requestState } = asked;
        const inputResponses = { approval: { action: 'accept', content: { answer } } };
        const done = await modern(
          { ...change, requestState, inputResponses },
          { elicitation: { form: {} } },
        );
        expect(said(done)).toMatchObject({ status });
        expect(await provider()).toBe(saved);
      });

      it('gives the link when the assistant cannot ask', async () => {
        const link = expect.stringContaining('/assistant/approve/');
        expect(said(await modern(change, {}))).toMatchObject({ status: 'pending', link });
        // An older assistant, which says nothing about itself here.
        expect(said(await rpc('tools/call', change))).toMatchObject({ status: 'pending', link });
        expect(await provider()).toBe('Old');
      });

      it('offers the tools only with the bookings permission and switch', async () => {
        const names = async () =>
          (await rpc('tools/list')).tools.map((tool: { name: string }) => tool.name);
        expect(await names()).toContain('delete_items');
        vi.stubEnv(ASSISTANT_ACCESS, 'plans');
        expect(await names()).not.toContain('delete_items');
        vi.stubEnv(ASSISTANT_ACCESS, 'bookings');
        connect('u-assaf', ['read', 'plans']);
        expect(await names()).not.toContain('delete_items');
      });

      it('serves the page its request, to its own person only', async () => {
        const { approvalId } = said(await rpc('tools/call', change));
        const page = `${url.replace(/\/mcp$/, '')}/me/assistant-approvals/${approvalId}`;
        const as = (sub: string, path = '', method = 'GET') =>
          fetch(page + path, {
            method,
            headers: {
              authorization: `Bearer ${signAccessToken({ sub, email: 'x@example.com' })}`,
            },
          });
        expect((await fetch(page)).status).toBe(401);
        expect((await as('u-noam')).status).toBe(404);
        expect((await as('u-noam', '/approve', 'POST')).status).toBe(404);
        const seen = await (await as('u-assaf')).json();
        expect(approvalViewSchema.parse(seen)).toMatchObject({ status: 'pending' });
        const updates = await fetch(`${url.replace(/\/mcp$/, '')}/me/updates`, {
          headers: { authorization: `Bearer ${appToken()}` },
        });
        expect(((await updates.json()) as { waiting: unknown }).waiting).toEqual([seen]); // the same view on both pages
        const res = await as('u-assaf', '/approve', 'POST');
        expect([res.status, ((await res.json()) as { status: string }).status]).toEqual([
          200,
          'approved',
        ]);
        expect(await provider()).toBe('Agoda');
      });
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
