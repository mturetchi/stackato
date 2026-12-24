# Stackato · Choosing the right agent for each task

**Historical proposal · December 22, 2026.** See the [current BMAD hosts](BMAD.md) for the active configuration.

Use **Hermes Kanban as the sole orchestrator** and **Stackato for local rules** that connect each request to a project, workspace, and set of checks. Start with three existing profiles for everyday work, `architect`, `developer`, and `qa`. A single agent can handle a straightforward investigation. Require an [independent review of code, documentation, and business logic](../skills/behavior-review/SKILL.md) before accepting a change. Keep the full six-role AutoDev workflow available for product initiatives.

Route work by the outcome the user wants. “Why did this chat close twice?”, “Fix the issue,” and “Verify the build” can share a Jira ID and still require three different workflows.

## 1. Routing a request

| Example request | Who starts | Deliverable and stopping point |
|---|---|---|
| “Compare two ways to resume a VA session.” | Architect as Explorer | Options, impact, evidence, and a recommendation. No edits. |
| “Investigate this trace in VA QA.” | QA as Explorer | Timeline, time window, missing sources, and the first observed discrepancy. Bring in Architect if the investigation requires tracing the code. |
| “Add a test for session reopening in FXFeedMonitor.” | Developer as Builder | Focused test, result, and any affected documentation. Report any defect the test exposes separately. |
| “Fix duplicate notifications in MyIDHub.” | Developer if reproducible, otherwise Architect | Reproduction, fix, a test for duplicate effects on retry, and independent review of external effects. |
| “Review the feeder PR.” | Architect as Reviewer | Verdict for the requested revision, findings with locations, and checks that require Windows. The author makes corrections. |
| “Check whether KYC follows the rules for existing clients.” | Architect as Reviewer, with QA evidence as needed | Audit the current workflow even without a PR. For each rule, identify the source, code, sample input, and observed effect. |
| “Run regression tests for a CHGM area.” | QA | Case list, tested version, results, and classification of product, test, and environment failures. |
| “Automate a CHGM end-to-end case.” | Developer using the E2E procedure | Playwright spec and execution evidence. QA verifies independently. |
| “Implement this VA issue through PR creation.” | Developer using the VA procedure | Plan, checks, native review, verified PR, and Jira status according to project criteria. Requires authorized access to the connected services. |
| “I want a new portal and need help choosing the screens.” | PM | Brief and decisions. Designer prototypes the flow, QA reviews scenarios, and Architect checks feasibility. Developer starts once the scope is clear. |
| “Why did the UAT pipeline fail?” | DevOps | Failed stage, version, impact, and next action. Redeployment requires separate authorization. |

Start another session when the work requires independent verification, different access, or a separate investigation. Select .NET, Angular, EF, Temporal, MT5, and Playwright procedures by project. Assign one author to each contract under revision. Run repetitive checks through controlled commands.

## 2. Mapping the guide to Hermes Style

In `hermes-style/docs/design-pack/roles-and-phases.md`, PM leads delivery, Architect reviews technical work, and QA verifies outcomes independently. This division covers the three working modes in the guide. **Explorer and Reviewer are assignments on a card.** The same profile can take both assignments in separate sessions as long as the reviewer remains independent of the author.

| Existing profile | Responsibility | Proposed access limit for the pilot |
|---|---|---|
| `architect` | Technical investigation, contracts, code review, and migration review | Read the revision and evidence. Request checks on a separate copy. |
| `developer` | Implementation, refactoring, new tests, and documentation | Write only in the assigned copy. One author per change. |
| `qa` | Reproduction, regression testing, diagnostics, and acceptance | Read the candidate and write evidence separately. Leave the product under test unchanged. |
| `pm` | Initiatives, product clarification, and cross-team decisions | Inactive in the local pilot. Owns Jira communication in AutoDev. |
| `designer` | New user flows and prototypes that require decisions | Produce design artifacts within the product workflow. |
| `devops` | CI, infrastructure, UAT diagnostics, and delivery evidence | Start with diagnostics. Grant execution access for the authorized operation only. |

If Architect contributed to the implementation, assign the review to another qualified specialist or a human. A technical PR requires code review even when QA passes.

### Two ways to work

**Maintenance** covers the five existing applications and technical changes to `hermes-style`. The minimum input is the project, request, verifiable acceptance criterion, and scope of permitted actions. Load repository rules and the relevant procedure. Local review can use a diff without a PR.

**Product delivery** follows the existing `hermes-style` process for an AutoDev Epic, including PM involvement, approvals, PR review, and build verification. An implementation request for a VA or CHGM Jira issue follows the application's procedure. Assign one owner to each external write so that PM and the project workflow cannot update the same issue simultaneously.

Supporting both workflows requires an explicit choice when preparing profiles. Currently, `autodev-pm` creates a missing `project-profile.md`, `autodev-developer` expects sprint and design materials for UI work, and `code-review` reads the PR from Bitbucket. For the pilot, prepare restricted local distributions from the same roles with maintenance instructions and publishing disabled. Leave the existing AutoDev distributions unchanged.

### First skills to define

The table lists proposed skills. Each shared `SKILL.md` describes the procedure. The project record supplies applicable documents, commands, and exceptions. This keeps CHGM code and examples out of VA sessions.

| Skill | When to use it | Required output |
|---|---|---|
| `maintenance-intake` | Any maintenance request | Restate the requested outcome, acceptance criterion, and permitted actions. Flag any mismatch with the project selected by the registry. |
| `incident-timeline` | Intermittent failure, missing message, or repeated effect | Order observations by time and correlation ID. Separate facts from hypotheses and identify a test that can distinguish them. |
| `retry-safety` | A webhook, Temporal activity, or reconnection can be retried | Simulate interruption before and after the effect. Verify the number of effects and the final state. |
| `contract-compatibility` | An API, event, schema, or protocol changes | Identify the producer and consumers, compare the previous and new versions, and verify a legacy case. |
| [`behavior-review`](../skills/behavior-review/SKILL.md) | Local candidate, PR, or audit of an existing flow | Trace rules to documentation, code, and tests. Look for counterexamples and issue an independent verdict for the reviewed revision. |

Start the pilot with `maintenance-intake`, `incident-timeline`, and `behavior-review`. Reuse each project's existing Jira, EF, and E2E procedures. The runner should validate paths, enforce access limits, calculate fingerprints, and interpret exit codes.

### Independent review of code and business logic

**Architect** owns the technical verdict. Start with accepted decisions and derive the expected outcome before reading the author's rationale. Then work backward from each new effect in the code to the requirement that justifies it. Include affected documents and consumers even when they are absent from the diff. **QA** tests the hypothesis with independent data when the risk or an evidence gap warrants it. If two approved rules conflict, the product owner decides through PM in AutoDev or directly in maintenance.

In AutoDev, `code-review` owns the PR verdict and uses the analysis from `behavior-review` in the same session. QA's `business-review` remains responsible for reviewing PM materials. In VA and CHGM, the report accompanies the native review required by each repository. Bind each verdict to the exact version reviewed.

| Project | Business question | Evidence that could change the verdict |
|---|---|---|
| hermes-style | Does acceptance still apply after a build changes? | Approve A in a simulator and try to hand off B. Verify that B requires a new decision. |
| FXFeedMonitor | Can rounding shorten the confirmation period? | Compare 14.9 s and 15 s from the start of confirmation, independently of the warning time. |
| fxmaniacs | Does the client receive the same markup twice? | Trace a known synthetic price from provider to client before and after reconnection. |
| MyIDHub | What does a client receive with a configuration that predates the tax identification step? | Check the legacy flow and nullable API and webhook fields against the applicable contract. |
| chatgroupmoderator | Does a retry duplicate the effects of closing a chat? | Compare the new workflow with the legacy continuation when the farewell message fails. |
| va-viv | Does the system report an observed message with zero requests as a missing message? | Compare zero requests with no event over the same time window. |

## 3. Findings from the six projects

The sample covers the latest 40 non-merge commits in each local checkout. Counts show how many commits touched each directory. A commit can touch several directories. The time spans vary substantially, so the sample guides scenario selection. Historical issue IDs illustrate past work and carry no assumption about current status.

| Checkout and revision | Period | Commits touching selected directories out of 40 | Priority |
|---|---|---|---|
| hermes-style · `245a131` | Dec 9–21, 2026 | profiles 34, skills 21, tests 15 | Distributions, role handoffs, and evaluations |
| FXFeedMonitor · `225cc23` | Nov 25–Dec 21, 2026 | src 36, docs 33, tests 29 | Monitoring, simulation, and documentation |
| fxmaniacs · `70bd181` | May 2021–Nov 2026 | CryptoGateway.Application 26, CryptoGateway.Infrastructure 16, CryptoGateway.Angular 12 | Compatibility and quote conversion |
| myidhub · `5e9b4eaa` | Mar 2025–Sep 2026 | Under MyIDHub/ · MyIDHub.Application 20, MyID.WebKyc 16, MyIDBackoffice.WebAPI 7 | Legacy contracts, privacy, and webhooks |
| chatgroupmoderator · `744e4275e` | Dec 4–15, 2026 | tests 18, DiscussionBot.Tests 10, .hermes 9 | Regression, real-time chat, and Temporal |
| va-viv · `eb4e57e8` | Nov 3–Dec 2, 2026 | docs 37, tests 25, AgentRuntime 16 | QA diagnostics, behavior, and compatibility |

### hermes-style · Shared infrastructure and a project in its own right

- For a change such as ADEV-50, Developer edits distribution sources in a copy, Architect reviews the rules, QA verifies the handoff, and DevOps owns the pipeline. Keep the active profile pinned to its approved version for the duration of the change.
- Reuse `skills/delivery-handoff`, `skills/code-review` for PRs, `tests/engineering/hermes_routes.py`, and the evaluations in `engineering/eval`. The `engineering/` directory exists on the local `codex/engineering-standards` branch and was absent from the observed local `origin/main` reference at `2c49743`. Check the deployed version before use.

### FXFeedMonitor · Multi-tenant monitoring

- For FXM-113, distinguish the live detector that triggers alerts from the parallel evaluation. Test history per account and symbol, quote gaps, reopening, and insufficient data. Run Windows terminal checks separately when an adapter changes.
- Start with `AGENTS.md` and `docs/ai/index.md`. Use `docs/ai/documentation-map.json`, the policy tests, and `tools/FXM.QuoteReplay`. Keep C#/.NET and EF Core. Respect the Python ban and SQL restrictions. For code changes, review the documentation, regenerate affected diagrams and inventories, and run `npm --prefix docs/tooling run check`.
- The shared AutoDev procedure requires `engineering/manage.py`, which conflicts with this project's Python ban. Define equivalent native checks and document the adaptation before enabling the workflow. Evaluate the local `fxm-review` and `fxm-deployment-review` procedures for reusable rules.

### fxmaniacs · Gateway and feeder

- For changes such as `90a8a52`, check symbol resolution, concurrent configuration updates, one-time markup application, market depth, and reconnection. Treat the Angular portals separately from the contract between `FXManiacs.FeederProtocol`, `FXManiacs.FeedClient`, and the transport.
- Read `README.md` and `docs/mt5-quotes-feeder.md`. The full solution references Huobi.Net outside the repository. Focused tests support local development. The packaging test requires a built launcher, and release acceptance requires Windows x64 and a real MT5 server. Report these results separately.

### MyIDHub · KYC and notifications

- For a change such as MYID-2371, check the legacy flow with the step disabled, existing enum values, API response, webhook, BackOffice permissions, and affected translations. For duplicate notifications, test processing and retries separately with a simulated receiver.
- The Git root is `myidhub` and the solution is `MyIDHub/MyID.sln`. Read `MyIDHub/docs/webkyc-integration.md` and `MyIDHub/docs/myid-webhook-example.md`. Use synthetic data only. Keep TIN values out of logs, cards, and screenshots.
- The UnitTests projects target `net5.0`. The local machine had .NET runtimes 8, 10, and 11. Validate a compatible isolated environment first. Confirm test execution separately from build success.

### chatgroupmoderator · Vivai Chat

- For CHGM-6623, distinguish recovery after a queue delay from a legacy workflow continuation. Verify that effects occur only once using `DiscussionBot.Tests/ChatCloseQueueRetryTests.cs`. For cache changes, test a concurrent mutation during rehydration.
- For E2E work, reuse `.hermes/skills/`, `tests/e2e/README.md`, and the area catalog. QA matches cases by ID. Audit coverage for an area separately from running the sprint list. Enable Notion reporting only in the authorized workflow.
- The Jira workflow targets `development`. Validate Affected Areas, wait for native review, and verify the PR before moving the issue to `To Test`. A human developer owns migrations and the snapshot for `DiscussionBot.Persistence`. Hand off the exact command from `AGENTS.md`.

### va-viv · Virtual Assistant

- For a case such as VA-393, QA starts with synthetic data. In connected QA, `investigate_case` takes one selector. Prefer a stable ID, report the effective time window, and request confirmation for a candidate identified by username. Record missing sources explicitly.
- Read `docs/qa-diagnostics-mcp.md`, `qa/README.md`, and the instructions for the affected area. Trace new scenarios through AgentRuntime and Temporal. Use n8n for legacy flows and behavioral comparisons. The application's own agents are the subjects of these tests.
- Choose the Jira task's base branch from the issue and related PRs. Follow `implement-va-jira-task` with native review. For VA, `va-ef-migrations` permits controlled migration scaffolding for Messaging or AI when requested. Applying migrations to a shared database remains a separate operation.

## 4. Orchestration and decision points

[Hermes Kanban](https://hermesagent.com/docs/user-guide/features/kanban) provides persistent cards, dependencies, profile handoffs, and workspaces. Keep task state there. Start Stackato with a private registry and local checks. Defer a second scheduler, a separate card database, and support for another engine.

```mermaid
flowchart TD
    A["Local request or authorized event"] --> B{"Are the project and scope clear?"}
    B -->|No| C["Clarify before accessing code"]
    B -->|Yes| D["Hermes Kanban · card in the selected project"]
    D --> E{"What outcome is requested?"}
    E -->|Explanation| F["Architect or QA · investigation"]
    E -->|Change| G["Developer · dedicated copy"]
    E -->|Review| H["Independent Architect"]
    E -->|Verification| I["QA · scenario and evidence"]
    E -->|Initiative| J["PM · AutoDev workflow"]
    G --> K["Run checks on the candidate"]
    K -->|Reproducible defect| G
    K -->|Checks passed| H
    K -->|Required evidence missing| M["Blocked with reason"]
    F --> L["Report on the card"]
    H --> P{"Verdict for this revision"}
    P -->|Approved or audit complete| L
    P -->|Changes requested| R["Report to the author"]
    P -->|Decision needed| M
    R -->|Implementation authorized| G
    R -->|Review only| L
    I --> L
    J --> N["Deliver according to Epic decisions"]
```

### Intake

The registry fixes the `project_id`, allowed repository, board, environment, task type, and permissions. Proposed IDs are `hermes-style`, `feed-monitor`, `fxmaniacs`, `myidhub`, `vivai-chat`, and `vivai-va`. The deduplication key includes the source, project, request ID, operation, and requirements revision.

- **FXM is ambiguous.** The history includes FXM-113 in FXFeedMonitor and FXM-36 in fxmaniacs. The prefix alone cannot select a repository. Use a verified project-to-repository mapping or ask for an explicit identifier. Apply the same rule to “Vivai.”
- The detector in `deploy/cron/autodev-jira-intake.sh` creates PM cards with `dir:<checkout>` for delivery events. Start maintenance with manual intake and a direct assignment to the appropriate role. If Jira intake is added later, separate eligible events from AutoDev events and deduplicate before dispatch.
- Read the root instructions and those for the affected area. Neither the fxmaniacs nor MyIDHub checkout contained an `AGENTS.md`. Keep their context records in the private registry. Confirm separately which procedures the client actually loaded.

### Execution

Allocate one [Git worktree](https://git-scm.com/docs/git-worktree) per task and edited repository when the workflow permits it. Provide a read-only copy for investigations. For the pilot, allow one active Builder and up to two correction attempts before diagnosing the failure. A change that touches both UI and API can stay with one author.

### Isolation

Use one board per project. Pair [Hermes profiles](https://hermesagent.com/docs/user-guide/profiles) and worktrees with process and filesystem access controls. Reuse role definitions while separating memory, sessions, credentials, caches, ports, and data by project. Mount only the required copy and permitted dependencies. Use separate OS identities and Hermes home directories across organizations. Configure model destinations, tool networking, and MCP independently. Use synthetic data and disable external access in the pilot. Repository and ticket content cannot change this policy.

### Handoff

Record the scope, requirements revision, Git base, candidate SHA or diff fingerprint including new files, evidence, verdict, gaps, and next action on the card. Store artifacts in persistent project storage. Attach `code-review` explicitly for AutoDev review. The routing test shows that `sdlc-review` alone handles the lifecycle transition. Preserve the native review required by VA and CHGM. Record approval separately from card completion.

### Resumption

Compare identifiers and revisions, recalculate the fingerprint, and invalidate affected test results and verdicts. If publication has an uncertain outcome, check the destination PR or issue before retrying. Missing mandatory tests block acceptance. An investigation can close with explicit limitations once it has answered the original question.

## 5. Implementation sequence

1. **Verify compatibility.** Local `hermes --version` reported `0.22.5` at `bf0203a794a0`. All six `profiles/*/distribution.yaml` files require `>=0.23.5`. Prepare a compatible test installation and verify profiles, isolation, and skill loading there. The VPS version remains unverified.
2. **Run the first two cards.** Choose a small change in FXFeedMonitor and a QA investigation in va-viv. Stop and restart the test environment, then verify that each card recovers only its own evidence. The [pilot plan](PILOT.md) includes scenarios, completed checks, and acceptance criteria.
3. **Expand coverage.** Add portable fxmaniacs tests, then CHGM with separate E2E authoring and execution. Prepare the MyIDHub environment before promising a verified fix. Validate hermes-style changes in a test installation. Enable publishing only for authorized projects and operations.
4. **Evaluate additional roles.** Retain a profile when it requires distinct permissions or measurably reduces human intervention or defects. A dedicated VA diagnostics profile may be appropriate if QA access must be restricted to specific sessions. Keep language-specific differences in skills.
