import type { AssistantConnection } from '@prisma/client';
import type { AssistantPermission } from '@waypoint/shared';
import type { z } from 'zod';

/** Who is calling a tool: the connection as it stood when the request came in. */
export interface AssistantCaller extends Pick<
  AssistantConnection,
  'userId' | 'permissions' | 'allTrips' | 'tripIds' | 'secretsAllowed' | 'documentNamesAllowed'
> {
  connectionId: string;
  /** The assistant's own name for itself. Untrusted text. */
  assistantName: string;
}

/**
 * One thing an assistant can do. The `/mcp` handler lists only the tools that both
 * `ASSISTANT_ACCESS` and the caller's permissions allow, and runs each call inside
 * `runAsAssistant`. A tool still checks which trip it may touch.
 */
export interface AssistantTool<Input extends z.ZodObject = z.ZodObject> {
  name: string;
  /** Shown to the person by some assistants. */
  title: string;
  /** Read by the assistant when it decides what to call. */
  description: string;
  permission: AssistantPermission;
  /** Set for a tool that only reads although its permission is a wider one. */
  readOnly?: boolean;
  input: Input;
  /** Drawn around the answer where the assistant's app can. The answer has to do without it. */
  card?: AssistantCard;
  /** Returns plain JSON. All of it reaches the assistant, except what is under `CARD_DATA`. */
  run(caller: AssistantCaller, input: z.output<Input>): Promise<Record<string, unknown>>;
}

/** A page an assistant's app draws in the chat (MCP Apps). */
export interface AssistantCard {
  /** `ui://…` */
  uri: string;
  name: string;
  title: string;
  /** A whole document that loads nothing: apps block every address by default. */
  html: string;
  /** Told to the assistant when its app has said it draws cards. */
  seen: string;
}

/** In a tool's answer, what only its card needs, such as the lines of a map. It goes out beside
 *  the answer (`_meta`), which assistants' apps hand to the card and not to the assistant. Still
 *  no place for a secret: that is the app's promise, not ours. */
export const CARD_DATA = Symbol('for the card');

/** In a tool's answer, the request that waits for the person's yes. The `/mcp` handler asks
 *  them in the assistant's own box where it can. Otherwise the answer goes out as it is, with
 *  its link. */
export const APPROVAL_ID = 'approvalId';

/** Keeps `run`'s input typed by the tool's own schema while the list stays uniform. */
export const defineTool = <Input extends z.ZodObject>(tool: AssistantTool<Input>): AssistantTool =>
  tool as unknown as AssistantTool;

/** What each group of tools provides. */
export interface AssistantToolSource {
  tools(): AssistantTool[];
}

/** A refusal the assistant should read, such as "that day is outside the trip". Its message is
 *  passed on as it is, so it must not quote the trip. */
export class AssistantToolError extends Error {}
