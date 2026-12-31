import { describe, expect, it } from 'vitest';
import { BookingToolsService } from '../approvals/booking-tools.service';
import type { AssistantToolSource } from '../assistant-tool';
import { AssistantReadTools } from '../read/read-tools';
import { ListToolsService } from '../write/list-tools.service';
import { PlanToolsService } from '../write/plan-tools.service';
import { TripToolsService } from '../write/trip-tools.service';
import { ASSISTANT_SKILLS, skillsFor } from './skills';

/** Listing tools touches none of what a service is built with. */
const toolNames = [
  AssistantReadTools,
  PlanToolsService,
  ListToolsService,
  TripToolsService,
  BookingToolsService,
].flatMap((source) => {
  const { tools } = source.prototype as unknown as AssistantToolSource;
  return tools.call({} as AssistantToolSource).map(({ name }) => name);
});

describe.each(Object.entries(ASSISTANT_SKILLS))('the skill %s', (name, { needs, text }) => {
  it('is one an assistant accepts', async () => {
    const { entries } = await skillsFor(needs);
    expect(entries.map((entry) => entry.frontmatter.name)).toContain(name);
  });

  // A tool that is renamed would otherwise leave the skill sending assistants to nothing.
  it('names only real tools, and needs each one it names', () => {
    const named = [...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(([, tool]) => tool);
    expect(new Set(named)).toEqual(new Set(needs));
    expect(toolNames).toEqual(expect.arrayContaining(needs));
  });
});
