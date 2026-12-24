# BMAD on Hermes

Stackato installs [BMAD Method](https://github.com/bmad-code-org/BMAD-METHOD) and [Test Architect](https://github.com/bmad-code-org/bmad-method-test-architecture-enterprise) using the [official installer](https://github.com/bmad-code-org/bmad-installer). The installer targets Hermes Agent. The [module lock](../bmad/skills-lock.json) records the exact tags, source commits and hashes. Hermes runs one isolated host for each entry in [hosts.json](../bmad/hosts.json).

| Host | Agent or skill | Responsibility |
|---|---|---|
| `bmad` | The BMad Agent | Chat, intake and final report |
| `bmad-agent-pm` | John | Product planning |
| `bmad-agent-analyst` | Mary | Requirements and rules |
| `bmad-agent-architect` | Winston | Architecture, investigation and infrastructure diagnosis |
| `bmad-agent-ux-designer` | Sally | UX |
| `bmad-agent-dev` | Amelia | Implementation, corrections and on-demand review |
| `bmad-tea` | Murat | Independent test design and verification |
| `bmad-code-review` | Code Review (skill) | Independent verdict and findings |

The team has seven members and eight Hermes profiles. The activity panel groups the independent review profile under Amelia and labels its read-only work. In Settings, select Amelia and switch between Development and Code Review to configure each model separately. The task timeline and verification evidence keep the actual review role.

## Responsibility boundaries

New UI sessions preload the selected skill using the Hermes session protocol. On each Kanban run, the first authenticated context call returns the assigned host's instructions. This also works after a handoff on the same card. References are available through Hermes skill_view. Role keys in the API remain stable for history and permissions. Prior DevOps sessions stay in the migration archive. Historical reviews retain their original run records.

The installer resolves personas and renders Amelia and Code Review in a disposable setup directory with BMAD's own scripts. Each assignment uses one checkout. Setup never runs a helper from a pull request. Stackato packages the eight selected entry points, the rendered references, the advisor digest and TEA knowledge. The locked modules contain additional workflows outside this selection. In particular the quarantined project-context writer is excluded.

Hermes Kanban owns scheduling. Stackato enforces workspace access, the quality contract, delivery consent, verification and Bitbucket posting. Amelia runs directly with the built-in review disabled. Her official REVIEW command loads the packaged `bmad-code-review` skill on demand. Stackato routes standalone reviews and final approval to a separate read-only Hermes profile running that same skill in a fresh session. Only that profile can issue an independent verdict. The independent reviewer uses BMAD low depth (two inline passes, handoff only). Medium and high require subagents in unattended mode. The host separately requires fresh checks for approval. BMAD Loop, automatic merges and deployments are disabled.

## Installation

Use Node 24+, npm, Git, Python 3 with PyYAML, uv, Bubblewrap and Hermes 1.0.8. A clean setup downloads the pinned modules and Python dependencies. Run from the checkout.

```bash
npm ci
node scripts/install.mjs
npm run build
stackato doctor
```

Use the Stackato desktop launcher or `hermes -p bmad`. The default Hermes home continues to hold the shared Codex grant and Atlassian MCP registration. Git uses the existing local account.

## One-time migration from v3

Back up the checkout, profile homes, boards and Stackato data. Install the new hosts first. Before using them, stop the idle Stackato server and Hermes session gateway, and let any pending default plugin installation finish. Keep unrelated gateways separate. Run `python3 scripts/migrate-bmad.py` for a dry run. Run the same command with `--apply` to perform the migration. It requires fresh BMAD hosts, idle work and recognized v3 distributions. It archives the managed v3 homes under the local Stackato backups directory, transfers compatible session stores and rebinds waiting assignments without dispatching them. It refuses unresolved review handoffs. Restart the desktop app and verify history, provider access and board status. Rollback requires the matching pre-migration checkout, boards, profiles and UI data.

## Updating

The module tags are pinned. Running a generic update preserves those pins. To evaluate a release, use a branch and select the new stable tags explicitly. This example reproduces the current selection.

```bash
npx bmad-method install -d ./bmad -m 'core-tools#v7.3.0,method#v7.3.0,tea#v4.10.3' -t hermes-agent -y --no-telemetry
npm test
npm run test:integration
npm run test:quality
```

Review the lock diff and upstream changes to scripts, tool needs and instructions. For a new installer release update the npm dependency and package lock together. Deploy with `node scripts/install.mjs` when idle. This runs BMAD setup again and keeps credentials outside Git. Refresh the UI and check the gateway. Use a clean checkout at the previous lock for a rollback. No background updater switches a running task to a new release.
