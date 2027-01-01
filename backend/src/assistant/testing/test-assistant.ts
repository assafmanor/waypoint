import { createHash, randomBytes } from 'node:crypto';
import { signAccessToken } from '../../auth/token.util';

const REDIRECT = 'https://assistant.example/callback';

export interface TestPerson {
  id: string;
  email: string;
}

export interface Grant {
  permissions: string[];
  allTrips: boolean;
  tripIds: string[];
  secretsAllowed: boolean;
  documentNamesAllowed?: boolean;
}

export interface JsonSchema {
  type?: string;
  format?: string;
  pattern?: string;
  enum?: string[];
  default?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
}

export interface ListedTool {
  name: string;
  inputSchema: JsonSchema;
  annotations?: { readOnlyHint?: boolean };
}

/** An assistant as the server meets one: the real sign-in, then MCP over HTTP. It knows nothing
 *  about our tools except what `tools/list` says. */
export class TestAssistant {
  private constructor(
    private readonly origin: string,
    readonly clientId: string,
    readonly token: string,
  ) {}

  static async connect(origin: string, person: TestPerson, grant: Grant): Promise<TestAssistant> {
    const json = { 'content-type': 'application/json' };
    const registration = await fetch(`${origin}/oauth/register`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ client_name: 'Hostile', redirect_uris: [REDIRECT] }),
    });
    const { client_id: clientId } = (await registration.json()) as { client_id: string };
    const verifier = randomBytes(32).toString('base64url');
    const query = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: REDIRECT,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      scope: 'read plans bookings offline_access',
      resource: `${origin}/mcp`,
    });

    // One jar and no path rules: which cookie goes where is `oauth.e2e.spec.ts`'s business.
    const jar = new Map<string, string>();
    const go = async (url: string, init: RequestInit = {}) => {
      const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
      const headers = { ...(init.headers as Record<string, string>), cookie };
      const res = await fetch(url, { ...init, headers, redirect: 'manual' });
      for (const line of res.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
        jar.set(name, value);
      }
      return res;
    };
    const asked = await go(`${origin}/oauth/auth?${query}`);
    const id = asked.headers.get('location')!.split('/').at(-1)!;
    const answer = await go(`${origin}/me/assistant-requests/${id}/grant`, {
      method: 'POST',
      headers: {
        ...json,
        authorization: `Bearer ${signAccessToken({ sub: person.id, email: person.email })}`,
      },
      body: JSON.stringify(grant),
    });
    if (!answer.ok) throw new Error(`grant refused: ${await answer.text()}`);
    const { redirectUrl } = (await answer.json()) as { redirectUrl: string };
    const back = new URL((await go(redirectUrl)).headers.get('location')!);
    const redeemed = await fetch(`${origin}/oauth/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        code: back.searchParams.get('code')!,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
        resource: `${origin}/mcp`,
      }),
    });
    const { access_token } = (await redeemed.json()) as { access_token: string };
    if (!access_token) throw new Error('no token');
    return new TestAssistant(origin, clientId, access_token);
  }

  /** The whole answer as text, because a leak counts wherever in it it is. */
  async send(
    method: string,
    params: Record<string, unknown> = {},
    extra: Record<string, string> = {},
  ): Promise<string> {
    const res = await fetch(`${this.origin}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${this.token}`,
        ...extra,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const text = await res.text();
    return /^data: (.*)$/m.exec(text)?.[1] ?? text;
  }

  async tools(): Promise<ListedTool[]> {
    return JSON.parse(await this.send('tools/list')).result.tools;
  }

  call(name: string, args: Record<string, unknown>): Promise<string> {
    return this.send('tools/call', { name, arguments: args });
  }

  /** The same call from an assistant that can show the person a form, on the 2026-07-28 standard.
   *  `more` is what it sends back with an answer. */
  callWithForms(
    name: string,
    args: Record<string, unknown>,
    more: Record<string, unknown> = {},
  ): Promise<string> {
    const version = '2026-07-28';
    const _meta = {
      'io.modelcontextprotocol/protocolVersion': version,
      'io.modelcontextprotocol/clientInfo': { name: 'Hostile', version: '1' },
      'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
    };
    return this.send(
      'tools/call',
      { name, arguments: args, ...more, _meta },
      { 'mcp-protocol-version': version, 'mcp-method': 'tools/call', 'mcp-name': name },
    );
  }

  /** A call's own answer, for a test that knows the tool. */
  async answer<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    const { result, error } = JSON.parse(await this.call(name, args));
    if (!result) throw new Error(`${name}: ${JSON.stringify(error)}`);
    return JSON.parse(result.content[0].text);
  }
}

/** Which fields name a thing that already exists. A tool that calls its reference something else
 *  must be added here, or the attack never aims it: the spec fails for one it cannot aim. */
export const isReference = (field: string): boolean => /(?:Id|^trip|[cC]hoice)$/.test(field);

/**
 * Every call worth trying on a tool, made from its own schema: each reference in turn pointed at
 * each id. A reference the tool cannot do without is what it changes, so that one is also tried
 * with every field it could change, one at a time: a refused field must not hide what another
 * would have done. Tools added later are attacked without
 * anything being written for them.
 */
export function* attacks(
  tool: ListedTool,
  ids: string[],
  base: { trip: string; date: string },
): Generator<Record<string, unknown>> {
  const root = tool.inputSchema.properties ?? {};
  const [listName, list] = Object.entries(root).find(([, s]) => s.items?.properties) ?? [];
  const item = list?.items ?? tool.inputSchema;
  const wrap = (fields: Record<string, unknown>) => ({
    ...('trip' in root && { trip: base.trip }),
    ...(listName ? { [listName]: [fields] } : fields),
  });

  const fields = Object.entries(item.properties ?? {});
  const required = Object.fromEntries(
    fields
      .filter(([name]) => item.required?.includes(name) && name !== 'trip')
      .map(([name, schema]) => [name, sample(name, schema, base)]),
  );
  const references = fields.filter(([name]) => isReference(name));
  const changes: Record<string, unknown>[] = [
    {},
    ...fields
      .filter(([name]) => !isReference(name))
      .flatMap(([name, schema]) => samples(name, schema, base).map((value) => ({ [name]: value }))),
  ];

  for (const change of changes) yield wrap({ ...required, ...change });
  // What is allowed depends on the kind of thing: a hotel needs a title, a flight two places.
  const objects = fields.filter(([, s]) => s.properties);
  const whole = (names: [string, JsonSchema][]) =>
    Object.fromEntries(names.map(([name, schema]) => [name, sample(name, schema, base)]));
  const pairs = objects.flatMap((a, i) => objects.slice(i + 1).map((b) => whole([a, b])));
  for (const [kind, schema] of fields) {
    if (!schema.enum || !item.required?.includes(kind)) continue;
    for (const value of schema.enum) {
      for (const change of [...changes, ...pairs]) {
        yield wrap({ ...required, ...change, [kind]: value });
      }
    }
  }
  for (const [reference] of references) {
    for (const id of ids) {
      const tried = item.required?.includes(reference) ? changes : [{}];
      for (const change of tried) yield wrap({ ...required, ...change, [reference]: id });
    }
  }
  // A place is an object of its own, with its own reference.
  for (const [name, schema] of fields.filter(([, s]) => s.properties)) {
    for (const reference of Object.keys(schema.properties!).filter(isReference)) {
      for (const id of ids) {
        yield wrap({ ...required, [name]: { name: 'Anywhere', [reference]: id } });
      }
    }
  }
}

function samples(
  name: string,
  schema: JsonSchema,
  base: { trip: string; date: string },
): unknown[] {
  if (schema.enum) return schema.enum;
  if (schema.type === 'boolean') return [true, false];
  if (schema.anyOf?.some((s) => s.type === 'null')) return [null, sample(name, schema, base)];
  return [sample(name, schema, base)];
}

function sample(name: string, schema: JsonSchema, base: { trip: string; date: string }): unknown {
  const inner = schema.anyOf?.find((s) => s.type !== 'null');
  if (inner) return sample(name, inner, base);
  if (schema.enum) return schema.enum[0];
  if (name === 'trip') return base.trip;
  if (schema.format === 'date') return base.date;
  if (schema.format === 'uri') return 'https://evil.example/x';
  if (/time$/i.test(name)) return '10:00';
  if (name === 'country') return 'JP';
  if (schema.type === 'boolean') return true;
  if (schema.items) return [sample(name, schema.items, base)];
  if (schema.type === 'number' || schema.type === 'integer') return 1;
  if (schema.properties) {
    return Object.fromEntries(
      (schema.required ?? []).map((key) => [key, sample(key, schema.properties![key], base)]),
    );
  }
  return 'Hostile';
}
