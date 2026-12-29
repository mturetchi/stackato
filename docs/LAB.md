# Review benchmark

Open **Stackato → Review benchmark** in the sidebar, directly below **Metrics**. You can also [open the benchmark](http://127.0.0.1:41768/benchmark) in a browser signed in to Stackato. It uses the same window, server, theme, session and navigation as your projects.

The benchmark opens on synthetic data. Real PRs require explicit selection and confirmation. Compare both engines here to get independent read-only results. For everyday use, [choose an engine directly in Chat](UI.md#choosing-the-execution-engine). Both engines support the normal assignment and delivery workflow in Chat. Benchmark runs remain separate from assignments and cannot post comments or authorize a push.

## Setup

Follow [Stackato setup](SETUP.md) for the main application. For Codex Native, install the [Codex CLI](https://developers.openai.com/codex/cli/) on PATH. The comparison uses the installed Hermes Agent for the second run. The tested versions are Codex CLI 0.178.0 and Hermes 1.0.8.

On first use the server prepares the pinned BMAD Code Review workflow. Preparing it needs uv and network access for any missing dependencies. After changing the BMAD lock, run `npm run benchmark:prepare` in the checkout and restart Stackato while idle.

## First comparison

1. Select a **Review scenario**. Choose **Hermes** or **Codex Native** for one review, or **Compare both** for two sequential runs. If only one engine is connected, Stackato selects it by default.
2. **Hermes** uses the shared OpenAI connection already configured in Stackato Settings. For **Codex Native** only, choose **Sign in** in Connections and enter the temporary code on OpenAI's device page. Native keeps its own login separate from desktop Codex and Hermes. Both engines can draw on the same allowance when signed in to the same account.
3. Check the displayed model and effort. A connected account can still have an ineligible model or insufficient quota. Model discovery alone cannot establish live inference access.
4. Choose **Start review** or **Start comparison**. This uses model allowance. The host checks the selected accounts, starts one review per engine and never retries a failed experiment or downgrades the model. Individual runtimes may handle transport retries internally. Each execution has a 15-minute deadline, including setup. A failure or stop cancels the remaining queue.
5. Open **Run history** for recent results. A page reload reconnects to the active experiment. A server restart preserves recorded metrics and marks unfinished runs interrupted. Start another run explicitly when ready.

## Scenarios

| Scenario | Scope | Known defects |
| --- | --- | ---: |
| Shipping fees | Original eight checkout cases | 3 |
| Small | Five pricing modules and ten inputs | 5 |
| Medium | Thirty modules and sixty inputs, including clean refactors | 15 |
| Large | 104 files in 26 chains of four modules each | 26 |
| Business logic | Twelve ledger cases across retry, concurrent updates, atomicity, expiry, replay and cancellation | 6 |
| Agentic review | Same ledger and inputs with model-directed evidence collection | 6 |
| Bitbucket PR | A selected open PR from a registered project | Unscored |

Business logic uses deterministic state inputs to simulate conflicts and lost acknowledgements. It does not run a distributed database. The synthetic test suite executes both Python revisions and checks the private scoring key against the outputs.

**Agentic review** allows up to three evidence rounds of six actions each, followed by one BMAD review. Stackato starts a fresh model turn for each round, carrying forward evidence. Both engines choose from the same host tools. They can read a synthetic module, search for literal text, inspect the diff or run selected regression tests with the system Python interpreter. Tests compare the two executable revisions and expose the candidate outputs and changed cases. The model cannot supply executable code or choose paths outside the fixture. Repeated or invalid actions stop the run. A report requires both inspection and test execution. The packet digest covers the common review task before tool results. The final evidence and number of calls can differ by engine.

**Bitbucket PR** uses the existing Atlassian MCP connection and Git read access. Choose the project and open PR. Stackato verifies the source and destination, computes the merge base and prepares a filtered text diff in a disposable repository. It refuses incomplete exports, binary changes and inputs exceeding 120,000 bytes of combined diff and context. The snapshot includes the project brief, PR description and available discussion. Check the displayed revision before confirming that the selected engines may receive this material. No model receives the snapshot during preview. Starting sends the pinned snapshot even if the branch has advanced since preview. Select the PR again to refresh it. Only the latest preview is available for up to 15 minutes. The local report retains identifiers and model findings, which may include private information. No PR code runs and no comments or approvals are published.

## What is measured

For synthetic scenarios Stackato builds two deterministic Git commits in a temporary directory. It sends a complete diff, a contract, case inputs and the rendered low-depth BMAD instructions to each engine. The host performs staging and reporting. Engines have no direct shell, repository access or delivery tools. Codex uses a fresh [App Server](https://developers.openai.com/codex/app-server/) thread over stdio in Bubblewrap. Hermes uses a tool-free agent process without a gateway, Kanban cards or project memory. It resolves authentication through the same profile as Settings, then restores the isolated benchmark home before starting the agent. Model requests need network access.

The packet digest identifies the shared review input. Engine-specific system prompts and structured-output handling can differ. Only synthetic cases have an automatic score. The host keeps the answer key separate, counts one match per defective case and treats duplicate or incorrect findings as false positives. A match requires the correct case, expected fee, observed fee and a relevant candidate line. Precision is matched cases divided by submitted findings. Recall is matched cases divided by known defective cases. No findings yields undefined precision. Invalid output remains unscored. Read the explanations separately to judge the suggested fixes.

Duration includes setup. Setup ends at the first review-start event. The remaining duration includes inference, any further tool rounds and scoring. The first engine also checks both connections before comparison. Model calls count Stackato submissions. Historical reports without call counts show N/A. Codex input includes cached input. Hermes records fresh input, cache reads and cache writes separately. Total tokens count the prompt and output once. Reasoning is included in output. Missing counters display as N/A. Token totals measure traffic and do not establish subscription charges. One fixture does not establish performance on real projects.

## Local API and recovery

The benchmark API uses the existing Stackato session cookie and same-origin JSON requests. The API accepts an optional review focus for a selected PR. It accepts no repository paths, shell commands or provider URLs.

- `GET /api/engines` returns the engine catalog and packet metadata. Optional `id` selects an engine.
- `POST /api/engines/codex/login` starts Native device authentication. Poll the catalog for progress or use `POST /api/engines/codex/cancel`. Manage the shared Hermes connection in Settings.
- `POST /api/experiments/preview` takes `scenario` (shipping, small, medium, large, business, agentic or pr). For pr include `project` and `prId`. Optional `focus` becomes part of the hashed review input. The response contains metadata and a hash.
- `POST /api/experiments` takes the chosen `scenario` and preview `hash`. PRs require the current hash and `confirmPR: true`. The default scenario is shipping. It also accepts a client UUID in `id` and a `mode` of `codex`, `hermes` or `both`. Reusing the same UUID, snapshot and mode returns the existing experiment. Only one experiment runs at a time.
- `GET /api/experiments` lists the latest 50 runs. `GET /api/experiments/:id/events` streams full state over SSE, including the current state on reconnect. `GET /api/experiments/:id/report` reads a saved report.
- `POST /api/experiments/:id/stop` stops the matching active experiment, including its pending work.

Stackato keeps benchmark history, its rendered skill, isolated sessions and the Native login in `~/.local/share/stackato-lab`. Hermes credentials remain in the Hermes credential pool. Keep this directory outside Git.

## Validate without paid inference

Run `npm run test:lab` for controller, API, scoring and recovery tests. After building the web app and running `npm run benchmark:prepare`, use `npm run test:lab:browser` with Chrome for the interface and `npm run test:lab:native` for the installed Codex app server with a loopback Responses fixture and no Hermes on PATH. With both engines installed, `npm run test:lab:engines` also exercises the Hermes runtime in a temporary home. The deterministic replies validate the adapters. A live comparison requires deliberate sign-in and a manual start.
