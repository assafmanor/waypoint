#!/usr/bin/env bash
# Is production up, and has it logged errors? One open issue per incident (ADR-0246).
# Needs GH_TOKEN, GH_REPO and OWNER.
set -euo pipefail
URL="${URL:-https://www.travelive.app}"
LABEL=production-problem
PAUSE="${PAUSE:-45}"

# Four tries, so a deploy's hand-over or one lost packet is not an incident.
fetch() {
  local try
  for try in 1 2 3 4; do
    if curl -fsS -m 15 "$URL$1" 2>/dev/null; then return 0; fi
    if [ "$try" -lt 4 ]; then sleep "$PAUSE"; fi
  done
  return 1
}

problem=""
if ! fetch /health/ready >/dev/null; then
  problem="Travelive is not responding, or cannot reach its database."
elif ! count=$(fetch /health/errors | jq -er .count); then
  problem="Travelive is up, but its error count could not be read."
elif [ "$count" -gt 0 ]; then
  problem="Travelive is up, but its server logged $count error(s) in the last 3 hours."
fi

open=$(gh issue list --label "$LABEL" --state open --limit 1 --json number --jq '.[0].number // empty')

if [ -n "$problem" ] && [ -z "$open" ]; then
  gh label create "$LABEL" --color B60205 --description "Opened by the production check" --force
  gh issue create --title "Production problem" --label "$LABEL" --assignee "$OWNER" --body "$problem

The details are in the Railway logs. This closes by itself once production is healthy again."
elif [ -z "$problem" ] && [ -n "$open" ]; then
  gh issue close "$open" --comment "Production is healthy again."
fi
echo "${problem:-healthy}"
