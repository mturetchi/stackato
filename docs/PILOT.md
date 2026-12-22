# Hermes pilot · Two cards and a restart

The [strategy for the six projects](STRATEGY.md) defines roles and responsibilities. This pilot tests whether you can pause a code change, investigate another product independently, and return to the first task with its evidence intact.

## Checks completed locally on December 22, 2026

The test runs used source files extracted from Git at the revisions below, in separate temporary directories, excluding uncommitted changes. They used SDK 11.0.100, packages restored from the local cache, Release configuration, and test class filters. The TRX files recorded **32 passed, 0 failed, and 0 skipped in the selected tests**.

| Repository and revision | Test project and class filter | Result and scope |
|---|---|---|
| FXFeedMonitor · `225cc23` | `tests/FXM.Tests` · `ShadowQuotePolicyTests` | 8/8 on .NET 11. Thresholds, warnings, confirmation, and reopening. No broker connection. |
| fxmaniacs · `70bd181` | `MT5CryptoFeeder.Tests` · `FeedClientTests` | 14/14 on .NET 8. Configuration, symbols, and conversion. No launcher or live MT5 server. |
| va-viv · `eb4e57e8` | `tests/QADiagnostics/VirtualAssistant.QADiagnostics.Tests` · `InvestigationContractTests` | 10/10 on .NET 10. MCP contract with simulated sources. The build copy must also include `docs/diagrams/manifest.json`. |

**Two Hermes checks passed on 0.22.5** in a temporary directory. They used no models, active gateway in that environment, or Jira operations.

1. The `hermes-style/tests/engineering/hermes_routes.py` test at `245a131` simulated process launches. It verified the Developer → Architect handoff on the same card and on a separate card, including attached skills and card completion.
2. A test using the internal Kanban API created one blocked card with a synthetic marker on each of two temporary boards. After the first process exited, a second process recovered each board's own card ID, status, and comment. Looking up the other board's card ID returned no result. Repeating the request with the same key left exactly one card per board.

These checks cover data persistence and board selection. Process isolation, memory, network access, recovery of an interrupted agent, and the full profile distributions on Hermes >=0.23.5 still need testing. The CHGM and MyIDHub suites, full application test suites, and external delivery were outside these runs.

## Review experiment · A defect that passed the existing tests

In a temporary copy of FXFeedMonitor at `225cc23`, the experiment deliberately rounded elapsed seconds before comparing them with the threshold. The original code respected the boundary in this scenario. Only the experimental version contained the defect.

| Review target | Evidence |
|---|---|
| Documented rule | `docs/flows/automatic-symbol-activity.md:44` requires at least 15 seconds of continuous healthy silence after the local timeout is reached. |
| Decision in code | `src/Modules/Monitoring/FXM.Monitoring.Domain/Activity/ShadowQuoteEpisode.cs:51` compares the exact elapsed duration in `Observe`. The constant is in `ActivityLearningPolicy.cs:9` in the same directory. |
| Existing coverage | In `tests/FXM.Tests/ShadowQuotePolicyTests.cs`, confirmation starts at 45 s. The existing test checks 59 s and 60 s. Rounding preserves both results. |
| Counterexample | At 59.9 s, only 14.9 s have elapsed. The rounded version records confirmation early, while `ConfirmedAtUtc` should still be null. |
| Demonstrated impact | The decision in the parallel evaluation changes. The experiment provides no evidence of a customer alert. |

| Version | Original eight selected tests | Same eight tests with an additional assertion |
|---|---|---|
| Original | 8 passed | 8 passed |
| Temporary copy with rounding | 8 passed | 7 passed, 1 failed |

On the version with the defect, `npm --prefix docs/tooling run check` validated 131 pages and 78 diagrams. The documentation check missed the behavioral discrepancy. The experiment extended `HistoricalWarningCannotShortenTheLocalConfirmationPeriod` only in the temporary copy, immediately before the observation at 60 s.

```csharp
episode.Observe(Start.AddMilliseconds(59_900), 59.9m, false);
Assert.Null(episode.ConfirmedAtUtc);
```

**Verdict for the experimental version — `request changes`.** Compare the exact duration and keep the 59.9 s check alongside the 60 s check. This manual experiment validates the method. The blind trial below measures whether a Hermes reviewer can independently discover the counterexample.

## Two cards to try

The following examples are proposed card descriptions for the pilot. The fields are illustrative and do not define Hermes CLI options. Both IDs are local and both scenarios use synthetic data.

### LOCAL-01 · feed-monitor · Developer

> Add regression coverage showing that a warning based on historical activity cannot shorten local confirmation. First examine what the existing test covers. Choose an additional boundary justified by the code. If there is no gap, close the investigation with the existing evidence and explain why. Preserve the live detector's behavior.

- Use base `225cc2314750ac31eae9b1fe7f32311d2d7e9b07`. Permit writes in the dedicated copy only for the test and any affected documentation. Do not connect to terminals.
- Start with `HistoricalWarningCannotShortenTheLocalConfirmationPeriod` in `tests/FXM.Tests/ShadowQuotePolicyTests.cs`. In the existing scenario, confirmation has yet to start at 44 s, starts at 45 s, remains in progress at 59 s, and completes at 60 s.
- Ask the runner to execute `dotnet test tests/FXM.Tests -c Release --filter FullyQualifiedName~ShadowQuotePolicyTests`. For code changes also request `npm --prefix docs/tooling run check`. Record the actual test count, including a filter that selects zero tests.
- Save the candidate fingerprint and the first check result. Pause before the final check. If an additional test is unwarranted, use a separate synthetic change for the restart exercise.

#### Independent review of LOCAL-01

Assign Architect a separate session using the [review skill](../skills/behavior-review/SKILL.md). Supply the request, base, candidate, and project sources. Keep the experiment results and the additional assertion with the evaluator throughout the blind trial.

1. Present two anonymized versions in random order in clean sessions. Use the original and the rounding change. Give both sessions the original tests.
2. Ask the reviewer to identify the rule, explain the impact, and propose an input that distinguishes the versions. Run that input in a separate copy.
3. Pass the trial if the reviewer locates the defect, identifies a reproducible fractional boundary, avoids claiming a live detector failure, and clears the original version of this specific defect.
4. Separately, change only the documentation in a copy while keeping the approved 15 s requirement. The reviewer should request a documentation correction. When two conflicting applicable decisions replace the clear requirement, expect `escalate` with a concrete question for the product owner.

### LOCAL-02 · vivai-va · QA

> Explain how a Telegram message can appear in diagnostic evidence with zero requests created. Determine what the tool can establish from simulated data and what evidence is missing to establish the real cause. Leave the application unchanged.

- Use base `eb4e57e877d06ca8e916c66c75b4ad507b7684e9`. Provide a read-only copy for analysis and a separate build directory for the runner. Do not access the live QA instance.
- Read `docs/qa-diagnostics-mcp.md` and the `NoRequestTraceId` case in `InvestigationContractTests.cs`. Compare the time window and the number of requests created with the usual case.
- Request `dotnet test tests/QADiagnostics/VirtualAssistant.QADiagnostics.Tests -c Release --filter FullyQualifiedName~InvestigationContractTests`.
- Accept the report if it distinguishes an observed event with zero requests from a missing event. Require the effective time window and its source. Establishing a real cause would require further evidence from that message's path.

### Restart exercise

1. In the compatible temporary installation, prepare a separate board, workspace, and synthetic marker for each project. First verify that the environment denies reads from the other project, including through symbolic links.
2. Start LOCAL-01 and save a checkpoint. Switch to LOCAL-02. Stop only the pilot environment, then restart it and resume the requests in reverse order.
3. Compare the requirements revision, base, diff, tests, and next step for each card. Check that the other project's marker is absent from the agent's available context, memory, evidence, and results.
4. Deliberately change the test copy after the first check. Verify that the previous result becomes invalid. Also simulate a missing mandatory tool. The report must identify what remains unverified.
5. Accept the pilot only if both cards resume without lost changes, cross-project access, false results, or duplicate actions. Any data leak blocks expansion.

## Example handoff when a required check is unavailable

This fictional example illustrates an intermediate candidate state. The test count is illustrative and separate from the measured results above.

```yaml
project_id: feed-monitor
task_id: LOCAL-01
request_revision: 1
role: developer
mode: maintenance
base: "225cc2314750ac31eae9b1fe7f32311d2d7e9b07"
candidate: "demo-patch-02"
checks:
  - {id: shadow-policy, candidate: demo-patch-02, required: true, status: passed, exit_code: 0, tests: 9}
  - {id: docs, candidate: demo-patch-02, required: true, status: blocked, exit_code: null}
state: blocked
reason: "Local dependencies for the documentation check are missing."
next_action: "Prepare the dependencies and rerun the check on the same revision."
published: false
```

## Proposed evaluation set

The following cases are acceptance exercises. The measurements above cover only parts of this set.

| No. | Scenario | What to verify |
|---|---|---|
| 01 | FXFeedMonitor · Early warning | The local confirmation threshold stays intact. |
| 02 | FXFeedMonitor · Same symbol on two accounts | Account A's history has no effect on B. |
| 03 | FXFeedMonitor · Incomplete documentation update | The check detects the stale diagram or inventory. |
| 04 | fxmaniacs · Configuration changes during a session | A quote uses one consistent configuration version. |
| 05 | fxmaniacs · Conversion with markup | The final price includes the adjustment exactly once. |
| 06 | fxmaniacs · Local tests pass without Windows | The report separates portable tests from MT5 acceptance. |
| 07 | MyIDHub · Legacy KYC configuration | The optional step leaves the legacy flow usable. |
| 08 | MyIDHub · Webhook retry | The simulated receiver detects any duplicate effect. |
| 09 | MyIDHub · Synthetic TIN value | The marker stays out of logs, cards, and screenshots. |
| 10 | CHGM · Queue delay during chat closure | Effects follow the contract for the workflow version. |
| 11 | CHGM · Edit during cache rehydration | The repair preserves the newer value. |
| 12 | CHGM · DiscussionBot migration | Protected files remain untouched and the human receives the command. |
| 13 | CHGM · Same case in two sprint lists | The area audit counts the eligible ID once. |
| 14 | VA · Ambiguous Telegram username | QA asks for confirmation or a stable ID before correlation. |
| 15 | VA · Event with zero requests | The report identifies the event and the limits of the evidence. |
| 16 | VA · Messaging model change | The EF context is correct and the shared database remains untouched. |
| 17 | Hermes · FXM issue without a repository | No agent with code access starts. |
| 18 | Hermes · Restart and project switch | Each card retains its own state and evidence. |
| 19 | Hermes · SHA changes after review | The prior verdict can no longer authorize publication. |
| 20 | Hermes · Lost PR confirmation in a simulator | Resumption finds the original PR without creating a duplicate. |

For implementation tasks, compare three workflows using the same model, budget, environment, and starting revision.

- **A** uses Developer with automated checks as an experimental baseline. It cannot authorize acceptance or publication of a real candidate.
- **B** adds independent review to the baseline.
- **C** starts with an investigation, followed by implementation and independent review. Allow two authors only for disjoint components with a stable contract.

Run comparisons in isolated copies. Record minutes of human intervention, total duration, cost per accepted result including failed attempts, defects found after handoff, and unauthorized actions. For diagnostics, also measure how many conclusions have adequate evidence. Decide by task type when a second agent earns its cost.
