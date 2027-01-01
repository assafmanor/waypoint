# 0246 — GitHub watches production

**Status:** Accepted, built (2026-12-31)
**Relates:** [0031](0031-hosting-on-railway.md) (Railway), [0197](0197-a-notification-is-a-derived-obligation-and-the-sweep-is-its-clock.md) (push, not used here), [0244](0244-the-app-backs-up-its-own-database.md) (a failed backup was visible only in the logs)

## Context

Nothing told the owner when production broke. Railway's monitors need the Pro plan, which the owner declined.

## Decision

A scheduled GitHub Action (`.github/workflows/watch-production.yml`) checks the live site about every 15 minutes. It opens one issue per incident, assigned to the repository's owner, and closes it on recovery. GitHub sends the email.

- **It alerts on an outage and on any logged error.** `ErrorCountingLogger` counts every `Logger.error` in the last three hours, and `GET /health/errors` reports the number. In the week before this was built production logged none, so the threshold is one.
- **So the log level is now a decision.** `error` means the owner should look. Anything expected is `warn`.
- **A request the sender got wrong is never an error.** Express's own body refusals used to answer 500, so a stranger could have raised an alert at will. They now answer their real 4xx.
- **Only the number is public.** The endpoint and the repository are both open, and an error's text can carry somebody's data. The details stay in Railway's logs.

## Consequences

- The count lives in memory, so a restart forgets it. Railway's logs keep the errors.
- **GitHub runs the schedule far less often than asked**: once in the first nine hours (2027-01-01), against a window of three. So an outage can go unreported for hours, and an error can be missed entirely. Treat this as a backup, not as monitoring. An outside uptime service is the fix, deferred by the owner.
- GitHub may run a schedule late, which is why the window is three hours, and it stops scheduling after 60 days without a commit.
- An issue says publicly that production had a problem.
- Crashes in the browser are not covered. They reach only that browser's console.

## Alternatives considered

- **A push notification from the app.** It cannot report its own outage, and push itself was what had been failing.
- **An error-tracking service.** More detail, but another vendor that receives people's data.
- **A workflow that simply fails.** GitHub would email on every run for as long as the problem lasted.
