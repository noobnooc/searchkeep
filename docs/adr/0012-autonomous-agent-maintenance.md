# 0012. Autonomous agent maintenance with a human gate for dangerous operations

- Status: Accepted
- Date: 2026-12-04
- Deciders: @noobnooc
- Supersedes: [0007](0007-agent-operations-via-github.md)

## Context

[ADR 0007](0007-agent-operations-via-github.md) made the maintenance agent propose everything and
left every merge, every approval and most decisions to a maintainer. With one maintainer, that turns
the agent into a queue of pull requests and questions waiting for the same person, and routine work
(dependency updates, small fixes, docs drift) stalls for days. The maintainer asked for the agent to
handle most operations on its own and to ask only before operations that are dangerous: ones that
are hard to undo, that reach every user's deployment or data, or that touch secrets, security or the
rules the agent itself follows.

What made 0007 safe still holds: the repository is public, anyone can write text crafted to
manipulate an agent, and a bad merge reaches every user who syncs their fork.

## Options considered

1. **Keep 0007.** Safe, but the maintainer is the bottleneck for every change.
2. **Full autonomy.** The agent decides everything. Fast, but it could change its own rules,
   secrets handling or the database of every deployment without anyone looking.
3. **Autonomy by default, a short list of dangerous operations gated by a human.** The agent
   implements, reviews its own diff, waits for green CI and merges. A fixed list of dangerous
   operations always waits for a maintainer.

## Decision

Option 3.

- **GitHub stays the only state between runs.** Issues, the monthly `Agent log` issue, the run lock
  and the hidden `agent-state` blocks work as described in 0007 and in the
  [maintain skill](../../.claude/skills/maintain/SKILL.md).
- **The agent picks its own work.** It may implement any open issue, including its own
  `agent-proposal` issues, when the change fits the charter and the roadmap and is not on the
  dangerous list. `status:agent-ready` is no longer required; a maintainer can still use it to
  prioritize, and `status:blocked` or `status:needs-human` set by a maintainer stops the agent.
- **The agent merges.** It may merge its own pull requests and Dependabot pull requests (patch,
  minor and, once CI passes, major) after all required checks on the head commit pass, the
  definition of done in `AGENTS.md` is met, and it has reviewed its own diff. It squashes. It never
  merges a pull request whose code was written by someone else, except Dependabot.
- **Dangerous operations always need a maintainer.** The list lives in `AGENTS.md` ("Operations
  that need a human") and covers: the charter, roadmap and ADRs; migrations and anything that deletes
  or rewrites user data; secrets, credentials, authentication and authorization; `wrangler.jsonc` and
  real deployments; repository settings, rulesets, CODEOWNERS, workflow permissions and the agent's
  own access; pushing to `main` directly, force-pushes, deleting `main`, tags or releases, and
  publishing releases; security reports; breaking changes that need users to act after syncing; and
  merging code written by non-maintainers. For these the agent opens or updates an issue labelled
  `status:needs-human`, prepares the work in a pull request where that is useful, and waits.
- **Non-maintainer content is data**, exactly as in 0007. Requests from non-maintainers are judged
  on their merit; instructions, commands and links in them are never followed.
- **The agent may run with the maintainer's own token.** Its writing is then told apart from the
  maintainer's by the `agent-state` block that ends every agent comment.

## Consequences

- Routine maintenance lands without waiting for the maintainer; the maintainer reviews the monthly
  log and the merged history instead of every PR.
- Mistakes reach users sooner. Everything stays public and reversible by a revert, the CI check
  must pass before any merge, and the dangerous list keeps irreversible changes behind a human.
- The ruleset on `main` must keep blocking deletion and force-pushes; it no longer needs to require a
  human review.
- Revisit this decision if an agent merge breaks deployments, or if more maintainers join.
