/** How to take a booking out of a confirmation, for whoever reads it: Travelive's own import
 *  (ADR-0247) and people's assistants through the `add-booking-from-email` skill (ADR-0245).
 *  One copy, so that the same confirmation gives the same booking both ways. */
export const READING_RULES = {
  LEGS: 'Each flight or train of a journey is its own booking, a connection and the way back too.',
  TIMES: 'Keep times as they are written. They are local to each place, so never convert them.',
  SECRETS: 'Leave out passport numbers, card details, door codes and passwords.',
} as const;
