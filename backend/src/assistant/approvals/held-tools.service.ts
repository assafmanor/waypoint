import { Injectable } from '@nestjs/common';
import type { AssistantCaller } from '../assistant-tool';
import { ListToolsService } from '../write/list-tools.service';
import { PlanToolsService } from '../write/plan-tools.service';

/** Runs a held call with the tool it was made to, once the person has said yes. */
@Injectable()
export class HeldToolsService {
  constructor(
    private readonly plans: PlanToolsService,
    private readonly lists: ListToolsService,
  ) {}

  run(
    name: string,
    caller: AssistantCaller,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const tool = [...this.plans.tools(), ...this.lists.tools()].find((t) => t.name === name);
    if (!tool) throw new Error(`No tool called ${name} can be held`);
    return tool.run(caller, tool.input.parse(input));
  }
}
