import type { AssistantConnection } from '@prisma/client';
import type { AssistantPermission } from '@waypoint/shared';
import type { z } from 'zod';

/** Who is calling a tool: the connection as it stood when the request came in. */
export interface AssistantCaller extends Pick<
  AssistantConnection,
  'userId' | 'permissions' | 'allTrips' | 'tripIds' | 'secretsAllowed'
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
  input: Input;
  /** Returns plain JSON. All of it reaches the assistant. */
  run(caller: AssistantCaller, input: z.output<Input>): Promise<Record<string, unknown>>;
}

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
