import { assistantAccessSchema, type AssistantAccess } from '@waypoint/shared';
import { ASSISTANT_ACCESS } from '../common/env';

/** The `ASSISTANT_ACCESS` switch, read per call. Missing or misspelled is `off`. */
export function assistantAccess(): AssistantAccess {
  return assistantAccessSchema.catch('off').parse(process.env[ASSISTANT_ACCESS]);
}
