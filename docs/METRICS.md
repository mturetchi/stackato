# Engineering metrics

Open **Metrics** in the sidebar. The default view covers all registered projects and all agents over seven local calendar days. Use the filters together to compare similar work. Pick **BMAD only** to exclude pre-migration runs. The chart switches between tokens, run counts and elapsed agent time. Select a row in **Breakdown** to narrow the scope. Open the same row again to clear its filter.

## Read the dashboard

- **Find expensive loops.** Choose an implementation workflow, sort **Results & ratings → Tasks** by most tokens, then open the assignment. Check the handoffs, correction rounds and failed checks. The token count for a task under an agent filter only includes that agent's measured runs.
- **Investigate slow work.** Compare median and P95 within the same project and workflow. Sort agent runs by longest first. Inspect verification logs and handoffs before attributing elapsed time to a model.
- **Check correctness.** Open an assignment and compare the result with the request and available evidence. Choose **Correct** for a fully supported result, **Partial** for useful work with a material gap, or **Incorrect** for an unsupported or wrong result. Choose **Unrated** to remove a score. A reviewer can be correct when reporting defects. A justified block can also be the right action.
- **Compare agents fairly.** The score on the overview uses completed task ratings. Selecting an agent switches the score to that agent's rated runs. Breakdown rows always use run ratings. A task rating never gets copied to participants. Review both the number rated and the mix of work, especially when one project has fewer samples.

## Token usage and repeated work

The dashboard displays all five token counters reported by Hermes. **Input + output** is the existing Stackato usage measure. **Reasoning**, **Cache reads** and **Cache writes** are presented separately to avoid double counting. Do not interpret the sum of all columns as a bill. Select **Breakdown → Token types** to compare projects or agent roles. In **Results & ratings**, select a token count to inspect the task or run. A dash indicates unavailable telemetry. An asterisk indicates partial coverage.

Choose **Tasks → Most cycles** and select the cycle count to inspect the sequence. The first actual run starts cycle 1, including initial planning. A return to Developer on the same card after QA or review starts a new cycle. This includes manually authorized rework and escalations through another specialist. A consultation alone does not start a cycle. Authorizing a correction and actually starting one are separate events. A task with no runs has zero cycles.

An immediate repeat by the same role on the same card after an unfinished attempt is a retry within that cycle. A user stop or successful completion breaks the retry streak. A read-only review can have multiple retries without any Developer rework.

**Possible loops** flags tasks with at least three cycles, two consecutive retries, or a repeated final checked candidate across Developer submissions. Candidate numbers are local to the task and refer to the last registered verification fingerprint in each run. Missing fingerprints supply no evidence of repetition. Alerts are investigative signals only and never stop work. A legitimate correction can require several rounds.

Cycle counts, alerts and the task inspector use the full matching assignment so that an agent filter cannot hide a handoff. Individual run rows include live counters if available. Cycle totals use ended runs. Usage after cycle 1 includes subsequent verification and reporting. It measures effort, not proven waste.

## Definitions

| Measure | Calculation and scope |
| --- | --- |
| Task | One Stackato Kanban workspace, grouped across all its cards. All cards must be done for completion. Counts of blocked tasks include triage and exclude user stops. |
| Run | One Hermes execution attempt, attributed to its recorded profile. A handoff on a shared card preserves both attempts. Planning decisions without a run are excluded. |
| Time window | The task creation date selects the cohort. Later attempts remain with their task. The chart groups by that date, so a resumed task can change a previous bar. All time includes retained history. |
| Performance | Run time spans start to end, including tool and provider waits. Agent time sums durations and may include overlap. Completed task time spans creation to the last completion and includes queue and human wait time. P50 and P95 use nearest rank over individual samples. P95 is often the maximum in small samples. |
| Ended runs | Completed, review or correction handoff, blocked, stopped by user, or other. The block rate is blocked attempts divided by ended attempts, including historical blocks that were resolved. Live attempts are excluded from time, token, rating and check totals. |
| Tokens | Reported input plus output across measured runs. Reasoning, cache reads and cache writes are shown separately. A zero is a measurement, a dash means unavailable. Share uses the measured total in scope. Per-task median requires all selected runs to have usage and end times. No subscription cost is inferred. |
| Verification | Passed registered check attempts divided by recorded attempts. Each retry counts separately. Zero selected tests are highlighted. This is neither individual test pass rate nor proof of business correctness. |
| Review | Completed reviewer verdicts only. A changes-required verdict is a recorded review decision. Finding counts can repeat across revisions. The final coordinator report is excluded. |
| First-pass approval | Approved implementations with zero recorded corrections divided by approved implementations with known correction history. Historical approval must match the stored fingerprint and completed reviewer run. This statistic grants no current approval. |
| Delivery | Tasks with recorded push evidence. A push does not imply a merge or deployment. |
| Correctness | Fully correct results divided by all rated results at the chosen level. Partial results stay in the denominator. Unrated results are excluded. A lack of ratings displays **Unrated**. |

## Data and limits

The authenticated local API reads retained Hermes boards, session counters and Stackato assignment records. Each update recomputes totals from the underlying records. Refreshing or restarting cannot append duplicate measurements. Missing boards, unreadable task files and incomplete event logs are flagged. Removed source data can reduce historical coverage. The dashboard refreshes every minute while open. It performs no inference, repository checkout, external export or automatic grading.

The metrics endpoint omits prompts, source text, raw logs and workspace paths. Only manual ratings require new storage, in the local UI SQLite database. A rating is keyed to the task result or specific run. It cannot authorize publishing or override verification. The existing project quality pilot still tracks structured finding outcomes separately.

The dashboard starts at Kanban admission. Ordinary chat, setup failures before a card exists and synthetic benchmarks are outside its scope. The dashboard cannot infer missed defects, a false-positive rate, time spent only in model inference or production failure rates. For those questions, collect labeled reference cases, repeat them on fixed revisions, and compare like-for-like results across releases. Sample both routine successes and difficult cases to reduce selection bias.

## Research behind the choices

- [Anthropic on evaluating agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents) distinguishes observed outcomes from execution traces and describes repeated trials, human calibration and regression suites.
- [OpenTelemetry on GenAI observability](https://opentelemetry.io/blog/2026/genai-observability/) explains timing and token consumption across model calls and tool use.
- [OpenAI on evaluating agent systems](https://developers.openai.com/cookbook/examples/partners/macro_evals_for_agentic_systems/macro_evals_for_agentic_systems) discusses routing, specialist handoffs and inspecting recurring patterns across traces.
- [DORA on software delivery performance](https://dora.dev/guides/dora-metrics/) recommends balancing speed and stability in application context. Stackato measures pre-delivery work. Its checks and pushes are not DORA production metrics.
