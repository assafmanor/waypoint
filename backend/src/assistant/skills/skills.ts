import { memorySkillFiles, SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { ADD_BOOKING_FROM_EMAIL, CHECK_TRIP, FILL_FREE_TIME, PLAN_A_DAY } from './skill-texts';

/**
 * Written instructions an assistant can fetch when a job fits (ADR-0245). They grant nothing and
 * nothing may depend on them: most assistants cannot read them yet, so a rule that has to hold
 * belongs in a tool, never here.
 */
interface AssistantSkill {
  /** The tools it cannot work without. Offered only to a caller who has all of them. */
  needs: string[];
  /** The whole `SKILL.md`. Its `name` must be the key it is listed under. */
  text: string;
}

export const ASSISTANT_SKILLS: Record<string, AssistantSkill> = {
  'plan-a-day': {
    needs: ['get_trip', 'get_day', 'add_plans', 'change_plans'],
    text: PLAN_A_DAY,
  },
  'fill-free-time': {
    needs: ['get_trip', 'get_day', 'add_plans'],
    text: FILL_FREE_TIME,
  },
  'add-booking-from-email': {
    needs: ['list_bookings', 'add_bookings', 'change_bookings', 'delete_items', 'check_approvals'],
    text: ADD_BOOKING_FROM_EMAIL,
  },
  'check-trip': {
    needs: ['get_trip', 'get_day', 'list_bookings'],
    text: CHECK_TRIP,
  },
};

/** The skills for a caller who has these tools, so access and permissions decide only once. */
export function skillsFor(toolNames: string[]): Promise<SkillCatalog> {
  const offered = Object.entries(ASSISTANT_SKILLS).filter(([, { needs }]) =>
    needs.every((tool) => toolNames.includes(tool)),
  );
  return SkillCatalog.load(
    memorySkillFiles(
      Object.fromEntries(offered.map(([name, { text }]) => [`${name}/SKILL.md`, text])),
    ),
    // Its one warning here is "no skills found", which is right for a caller with few permissions.
    { strict: true, onWarning: () => undefined },
  );
}
