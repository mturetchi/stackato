# Stackato v3 · Project-aware engineering agents for Hermes

Talk to the Orchestrator in English or Romanian. Name one project and describe the outcome. Hermes runs the agents, maintains the board and schedules handoffs. Stackato binds work to that project and checks the evidence before delivery. [Release notes](docs/RELEASES.md) cover the upgrade and validation.

New Vivai VA worktree implementations use the [engineering quality pilot](docs/QUALITY.md). Follow each acceptance criterion, QA result and review decision in **Changes & review**.

## Start here

Open **Stackato** from the Linux desktop or application menu. Choose **Set up agents**, sign in to OpenAI once for the team, and select a repository. Send a question or a task in English or Romanian. The [workspace guide](docs/UI.md) covers installation, permissions, review and recovery.

### Terminal entry points

After [installation and sign-in](#installation-and-additional-repositories), open the Orchestrator from any directory.

```bash
hermes -p stackato-orchestrator
```

Try “Investigate delayed alerts in FXFeedMonitor and report the business rule and the relevant tests.” For an implementation, explicitly ask for a fix or feature. The local chat tool `stackato_orchestrate` lists projects, previews the request, starts work without an existing card and reads assignment status. It uses the current Hermes user turn. Name the project again when requesting status and include the card ID. The tool accepts project IDs and unambiguous repository folder names.

The CLI reaches the same Orchestrator through an intake card. Start with a preview.

```bash
stackato doctor
stackato projects
stackato task feed-monitor "Investigate delayed alerts, implement the fix, verify business rules and push the reviewed changes." --preview
stackato task vivai-chat "Review duplicate moderation actions" --hold
stackato progress vivai-chat CARD_ID
```

Remove `--preview` to submit work. `--hold` creates a blocked intake with no inference. Release it with `stackato resume-task PROJECT CARD_ID`. The preview shows a suggested route and the permitted choices. The Orchestrator reads approved project knowledge, chooses a workflow from [the routes](workflows/routes.json), and creates dependent assignments with a final report. A repeated route reuses those cards. Use `progress` on any assignment card to inspect the whole chain, blockers, checkpoints, results, approval and actual delivery. Reports remain on the board for later retrieval.

The launcher recognizes common imperative requests in both languages. Questions, examples and unrecognized implementation wording default to read-only access. Use a direct command for exact control. Use explicit Git push language or `--push` on implementation tasks. Check the preview for both permissions. Prompt text from files, model-supplied tool arguments and project memory cannot grant delivery. The original request is preserved as user input. Agents write assignments, handoffs, durable notes and reports in English.

**Model access.** The eight distributions use `openai-codex` with [role-specific Sol and Astra defaults](docs/MODELS.md). Dispatch sends prompts, project context and selected tool output to the configured provider. Use it only for approved projects. Use host access only for trusted code and tasks.

## Direct specialist commands

| Command | Agent | Scope |
|---|---|---|
| `stackato ask vivai-va "Find the first cause of a missing reply"` | Orchestrator | Assign one read-only specialist on the same board. |
| `stackato investigate vivai-chat "Trace retries during chat closure"` | Architect | Trace behavior and compare options. |
| `stackato build feed-monitor "Add a fractional-second boundary test for shadow confirmation" --nuget` | Developer | Work on a real branch and request independent review. |
| `stackato review fxmaniacs "Check markup and reconnect behavior" --base HEAD^ --nuget` | Reviewer | Compare the last commit with its parent. |
| `stackato test vivai-va "Verify the investigation contract with synthetic cases" --nuget` | QA | Reproduce and test without editing the candidate. |
| `stackato requirements myidhub "List the acceptance cases for legacy KYC configurations"` | Analyst | Derive business rules from evidence. |
| `stackato design feed-monitor "Propose empty and error states for the incidents list"` | Designer | Propose user flows, text wireframes and acceptance criteria. |
| `stackato diagnose hermes-style "Check the release pipeline prerequisites"` | DevOps | Inspect CI and recovery procedures without operating infrastructure. |

## Repository access and push

**Developer commands in implementation workflows run with your Linux account permissions.** They can write files, access the network, restore dependencies, use your Git configuration and SSH agent, commit and push. This includes access outside the assigned repository. The worktree protects your current edits from ordinary branch work. It provides no OS isolation. Use `--snapshot` for untrusted inputs.

```bash
stackato build feed-monitor "Add a boundary test" --branch codex/quote-boundary --push
stackato fix-bug vivai-va "Correct the diagnosis window" --in-place
stackato build hermes-style "Try a policy change offline" --snapshot
stackato status feed-monitor CARD_ID
stackato evidence feed-monitor CARD_ID
stackato push feed-monitor CARD_ID
```

- The default creates a linked Git worktree at committed HEAD on a new `codex/stackato-…` branch. It shares Git history, remotes and branches with the registered repository. Use `--branch NAME` for a new named branch. Inspect worktrees with `git worktree list`.
- In the desktop app, **Fix findings** uses an isolated local clone on the reviewed PR source branch. An authorized push updates the same PR after independent approval and a fresh check of the remote branch. Existing assignments keep their original destinations.
- `--in-place` uses the registered checkout on its current branch, including existing changes. Avoid concurrent edits. Confirm the active branch before using it. Changing branches stops the assignment. Use `stackato path PROJECT CARD_ID` to locate the actual working directory.
- Add `--push` to have Stackato push the approved commit to the same branch name on origin. Stackato requires a clean candidate, an unchanged destination, registered passing checks and independent review. PR updates require a fast-forward from the exact reviewed tip, guarded by an explicit Git lease. Check the implementation card's delivery status separately from Kanban completion. To retry or publish an approved local commit, use `stackato push PROJECT CARD_ID`.
- The Developer is instructed to commit locally and leave delivery to Stackato after independent approval. Direct shell commands operate with your own permissions and can bypass the automatic review gate. Reviewers and QA retain read-only workspace access. No automatic merge or deployment is configured.
- `--snapshot` keeps the original offline Developer workflow. Existing cards retain their original permissions. `ask` routes read-only requests.

## Direct workflows

Use one of the six project IDs from `stackato projects`. Start with `--preview` to inspect the route without creating a task. The following requests use the configured model on dispatch.

```bash
stackato onboard-project hermes-style
stackato plan-task myidhub "Map legacy KYC configuration behavior"
stackato implement-feature vivai-va "Add a regression case for missing diagnostic results" --nuget
stackato fix-bug vivai-chat "Reproduce duplicate closure messages and fix the cause" --nuget
stackato review-change feed-monitor "Check shadow confirmation timing" --base HEAD^ --nuget
stackato verify-change fxmaniacs --nuget
stackato resume-task feed-monitor CARD_ID
```

| Workflow | Execution |
|---|---|
| onboard-project | Index committed sources locally. Architect checks the source material and proposes project facts. Use `--local` to index without a card or inference. |
| plan-task | Analyst establishes acceptance criteria. Architect maps impact and proposes a plan. |
| implement-feature | Analyst → Architect → Developer → independent Reviewer. |
| fix-bug | Analyst → Architect → QA reproduction → Developer → independent Reviewer. |
| review-change | Reviewer inspects the selected diff or a workflow at HEAD and runs required checks. |
| verify-change | QA runs the registered checks and evaluates scope-specific evidence. |
| resume-task | Refresh the existing workspace and release a blocked card. The original revision stays pinned. |

The launcher creates dependent cards with the same assigned workspace. An unfinished parent prevents its child from running. Use the first ID to start a held workflow and the ID of the currently blocked stage to continue. Developer and Reviewer share the final implementation card through native Hermes handoffs. The Reviewer independently reruns verification. Each new correction requires fresh checks. Two automatic correction rounds are allowed. For remaining defects, choose **Authorize one more round** in Stackato to return the current card to Developer and require fresh independent review. A worker failure blocks the card. Use `stackato status PROJECT` to locate the active stage.

### Project knowledge

```bash
stackato onboard-project feed-monitor --local
stackato memory list feed-monitor
stackato memory show feed-monitor ENTRY_ID
stackato memory approve feed-monitor ENTRY_ID
stackato memory forget feed-monitor ENTRY_ID
```

Review each pending entry against its source before approving it. Discovery indexes the project brief, instructions, documentation, architecture, build definitions and test targets. Its suggested commands are hints. A worker can propose a short English note with a tracked file as its source. Approval and deletion are local operator actions. The source revision, content identity and validation date travel with approved knowledge. When a source changes, its old entry is marked stale and excluded from worker knowledge. Re-run onboarding or propose a replacement. A historical task checks its own pinned revision and actual candidate files.

The optional preferences array in `~/.local/share/stackato/preferences.json` holds non-sensitive English guidance shared by every project. Company memory, automatic profile memory and session search stay disabled. Task checkpoints are durable within one assignment. Session context is temporary, though Hermes retains its own session history.

### Review evidence

```bash
stackato evidence feed-monitor CARD_ID
```

Inspect the current fingerprint, latest results, checkpoints and approval. Each task directory stores `state.json` and `events.jsonl` outside the candidate. Registered checks run from [host definitions](projects/checks.json) in disposable copies. Only the configured command can produce a receipt. Developer and Reviewer each need passing checks from their own run. Missing tests, skipped or zero selections, changed candidates, unsupported projects and failed checks prevent approval. A documentation validator uses exit status and has no test count. The FXFeedMonitor runner adds a 14.9-second assertion to the disposable test copy.

These checks establish a minimum. Review affected business rules, documentation, implementation and downstream consumers separately. Report additional relevant checks, gaps and unresolved product decisions. A human should inspect test changes and the diff before accepting the result. Tests execute repository code inside the sandbox and can only demonstrate the behavior they actually exercise. Approval alone does not trigger a push. Automatic delivery requires explicit publication authorization at intake.

The six registered suites cover shadow quote policy and documentation, MT5 feeder behavior, MyIDHub application tests, DiscussionBot tests, VA diagnostics and Hermes policy tests. All .NET checks use offline restore. Real Git tasks use the read-only package cache for registered checks. For snapshot checks, specify `--nuget` when authorized. Missing platform runtimes, packages or services must remain visible. For a new project, register trusted checks in [the check catalog](projects/checks.json) before relying on acceptance.

See [policy coverage and lifecycle events](policies/README.md) for the fourteen controls, triggers and remaining limits.
See [local validation](docs/VALIDATION.md) for the six project results and known blockers.

## Follow a card

Replace `CARD_ID` with the ID printed by the launcher. The commands below use the feed-monitor board.

```bash
stackato status feed-monitor
stackato status feed-monitor CARD_ID
stackato path feed-monitor CARD_ID
stackato diff feed-monitor CARD_ID
stackato resume feed-monitor CARD_ID
stackato dispatch feed-monitor
```

- `status` shows the board or one card's history. `path` prints the working directory. `diff` includes committed and tracked changes against the initial revision and lists new files. Inspect the new files separately.
- `resume` unblocks a held card or retries a blocked one after resolving the cause. It reuses the assigned workspace. Create a fresh request for a newer revision.
- On launch or resume, Stackato reuses the local Hermes gateway or starts a session gateway with the Kanban scheduler and no messaging adapters and requests a dispatch pass for up to one eligible worker on that board. Hermes chooses the next eligible card. Its dispatcher can also pick up pending work. Use `dispatch` for an additional pass, including a pending review handoff.
- Developer requests same-card review from `stackato-reviewer`. A correction returns to Developer. The reviewer checks the rule, code, documentation, consumers and evidence. A blocked check stays visible. Branch delivery is separate from completion. Deployment and tracker actions are outside the workflow.
- Cards, worktrees and snapshots persist locally. Remove finished Git worktrees with Git's normal worktree commands once you no longer need the checkout.

## Choose the input

| Option | Effect |
|---|---|
| Default | Real worktree for coding tasks and offline snapshot for read-only tasks. A review without a base audits the requested behavior at HEAD. |
| `--base REF` | Use an explicit comparison revision such as `HEAD^` or a local target branch. The comparison is direct. For a branch-only review use the merge-base SHA. |
| `--working` | Prepare an offline snapshot including tracked working changes relative to HEAD, including staged edits. Untracked files stay out. |
| `--nuget` | Mount the local NuGet package cache read-only if available. Use only when access to the shared package cache is appropriate. |
| `--no-dispatch` | Suppress the explicit dispatch call. An active Hermes scheduler can still pick up ready work. Use `--hold` for a guaranteed pause. |
| `--hold` | Create a blocked Kanban card. No inference until the card is released. |
| `--preview` | Show routing and resolved revisions without preparing a workspace or submitting a card. |

Offline snapshot mode uses Git archive and a private Git index as a comparison baseline. It has no Git history, remotes, or write access to the original index. Submodule contents, Git LFS downloads, ignored dependencies and local environment setup may be absent. The exporter excludes common credential filenames including .env files, private keys, NuGet configuration and local MCP settings. For vivai-chat, the two Vivai.Secrets library folders retain C# source and project files while other Secrets content stays excluded. Filename filtering cannot detect secrets embedded in other tracked files. Review sensitive repositories before dispatch.

## Installation and additional repositories

The desktop application and full test suite require Node.js 24+ and the packages installed by `npm ci`. The CLI alone requires Node.js 20+, Git, tar, Bubblewrap at `/usr/bin/bwrap`, and Hermes CLI on PATH. The installer also requires Python 3 with PyYAML. This build targets Hermes 1.0.8 and uses the standard Hermes home. Make sure the local user bin directory is on PATH.

```bash
node scripts/install.mjs
stackato login
npm ci
node --test tests/*.test.mjs
STACKATO_PILOT=1 node --test tests/pilot.test.mjs
python3 tests/hermes_integration.py
stackato register example /absolute/path/to/repository
stackato investigate example "Identify the main application and test commands" --preview
```

The pilot and integration checks require the six sibling repositories and an installed Stackato environment. The pilot runs the real FXFeedMonitor checks with the local read-only NuGet cache. The integration test uses the installed Hermes runtime, scripted tool calls and disposable local Git repositories, including a bare push destination. It uses no model.

Each [agent](agents/) has a `SOUL.md`, a native `distribution.yaml`, a `config.yaml` and a `skills.txt` selection. The installer appends [the shared operating policy](policies/worker.md), packages the selected files from twelve shared skills and installs [the guard plugin](plugins/stackato-guard/) with machine-specific paths. The Reviewer also receives Hermes’ bundled review lifecycle when available. Hermes exposes installed agents as profiles. Rerun the installer to update managed homes. It preserves local configuration changes and refuses unrelated homes with matching names. Keep credentials outside Git.

For shared ChatGPT subscription access, use **Settings → Sign in with OpenAI** or run `stackato login` once. The eight installed profiles inherit the default Hermes credential pool. Automatic adoption of the separate Codex app login is disabled in Stackato profiles. `stackato doctor` checks local configuration and credential presence. Use **Test connection** or **Compare Sol and Astra** to verify inference. See the [model guide](docs/MODELS.md) for override, quota and migration behavior.

Local files are under `~/.local/share/stackato`. The private registry is `projects.json`, and task workspaces or in-place assignment directories are under `tasks/<project>/<run>/repo`. Hermes keeps profiles under `~/.hermes/profiles/stackato-*`. Keep this checkout available because the launcher and local worker use it at runtime.

## Boundaries and verification

Read-only workspace commands, registered checks and snapshot Developer commands run in a fresh Bubblewrap sandbox with no external network, a temporary home, a read-only Git index and access to the task copy. The profile plugin authenticates the live Hermes claim on each operation and selects the assigned project, card and workspace. Developer host commands run outside this sandbox. Use a temporary build copy for read-only checks. Commands have a 120-second timeout, and sandbox temporary files do not persist between calls.

The profiles disable automatic memory, session search, native shell and native file tools. The coordinating profile uses Kanban without workspace tools. The registries, assignment IDs, skills and Hermes process remain within one trusted local user account. Board separation and assignment IDs alone do not establish isolation between companies. Use independent OS identities and Hermes homes for that case.

The [strategy](docs/STRATEGY.md) and [pilot](docs/PILOT.md) describe the original proposal and acceptance exercises. The current implementation uses dedicated maintenance profiles, including a separate Reviewer, real Git worktrees and optional offline snapshots. The six AutoDev distributions have their own version requirement and remain separate. The [review procedure](skills/behavior-review/SKILL.md) defines the evidence and verdicts.
