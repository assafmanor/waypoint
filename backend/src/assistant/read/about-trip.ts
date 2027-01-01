import { z } from 'zod';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AssistantCaller } from '../assistant-tool';
import { assistantTrips, chooseTrip, tripQuestion, type AssistantTrip } from '../trip-choice';
import { cleanerForTrips } from './clean-text';
import { TripView } from './trip-view';

type Json = Record<string, unknown>;

export const trip = z
  .string()
  .max(200)
  .optional()
  .describe(
    'The trip’s id, name or destination. Leave it out unless the person said which trip: the current or only upcoming one is used.',
  );
export const NO_CHANGES = 'Reads only.';
export const SHOWN = 'Call it once. In an app without cards, write the answer out yourself.';

/** Runs `answer` on the trip that is meant, or answers with the question to ask. */
export async function withTrip(
  prisma: PrismaService,
  caller: AssistantCaller,
  named: string | undefined,
  answer: (trip: AssistantTrip) => Promise<Json>,
): Promise<Json> {
  const trips = await assistantTrips(prisma, caller);
  const choice = chooseTrip(trips, named, new Date());
  if (choice.kind === 'chosen') return answer(choice.trip);
  return tripQuestion(
    choice,
    await cleanerForTrips(
      prisma,
      trips.map((t) => t.id),
    ),
  );
}

/** The same, with the trip as an assistant may see it. The answer names its trip. */
export const aboutTrip = (
  prisma: PrismaService,
  caller: AssistantCaller,
  named: string | undefined,
  answer: (view: TripView) => Json | Promise<Json>,
): Promise<Json> =>
  withTrip(prisma, caller, named, async (chosen) => {
    const view = await TripView.load(prisma, caller, chosen);
    return { trip: view.header(), ...(await answer(view)) };
  });
