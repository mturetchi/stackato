# Stackato v3 validation

On December 22, 2026 the upgrade from Hermes 0.22.5 to 1.0.8 was verified against stable commit `a6a705983d77`. All six Kanban databases passed SQLite integrity checks. The pre-upgrade and post-upgrade task inventories matched on ID, status, assignee, title, body and workspace. The held feed-monitor assignment remained blocked. No registered project branch was published.

| Exercise | Result |
|---|---|
| Distribution installation | All eight managed homes upgraded in place. A clean source copy installed and updated all eight in a temporary home using the native Hermes distribution APIs with an offline provider override. The local configuration override survived. |
| Routing | English and Romanian requests resolved across all six project IDs and repository names. Ambiguous projects, negative instructions and examples were tested. |
| Interactive intake | A local turn without a card previewed project knowledge, created one held assignment and retrieved status. Duplicate calls reused its ID. Mismatched sessions, stale turns and model-supplied project overrides were rejected. |
| Kanban and memory | Separate worker processes resumed a checkpoint after a blocked run. Invalid claims, cross-project workspace access, missing evidence and stale approvals failed. All six repositories passed read-only review access and onboarding checks. |
| Delivery | A disposable Git worktree produced real commits. Two corrections went back to Developer. A third was refused. The Reviewer independently ran the policy suite and approved the exact commit pushed to a local bare remote. The Orchestrator read the handoff and delivery receipt before completing its report. |
| Regression | The actual FXFeedMonitor documentation check and eight shadow-policy tests passed on the test copy. The synthetic early-confirmation change failed the fractional-second boundary case. |
| Historical Copilot check before migration | With temporary authentication the Orchestrator used Copilot `gpt-4.1` to call the project-list tool and correctly reported six projects. Copilot rejected the earlier `gpt-6.1-sol` model. The smoke test sent no source code. Persistent sign-in is separate. |
| Gateway | Verified the local session gateway and embedded Kanban dispatcher. A full gateway showed a Telegram polling conflict. The session gateway leaves messaging adapters asleep. |

Run the commands in [the setup guide](../README.md#installation-and-additional-repositories) to repeat the automated checks. The pilot-enabled Node run passed all 16 tests. The workflow integration test uses scripted tool calls. It measures the enforcement and handoff behavior independently of model judgment. A live multi-agent implementation and a real external push were outside this test.

## Earlier v2 project suite results


The December 22, 2026 run used the installed Hermes runtime, temporary boards, committed repository snapshots and scripted tool calls. It sent no requests to an inference provider. The results describe these snapshots only. A new card must produce its own evidence.

| Project | Revision | Check | Outcome |
|---|---|---|---|
| hermes-style | 245a131 | Engineering policy tests | 6 passed independently in both Developer and Reviewer runs |
| FXFeedMonitor | 225cc23 | Shadow quote policy and documentation | 8 passed with the disposable boundary assertion. Documentation validation passed. The synthetic rounding regression failed the new assertion as expected. |
| fxmaniacs | 70bd181 | MT5 feeder client | 14 passed |
| MyIDHub | 5e9b4ea | Application unit tests | Blocked during offline restore. Missing packages include the requested Hyperledger.Aries version. .NET 5 is also absent from the sandbox runtime list. |
| chatgroupmoderator | 744e427 | DiscussionBot tests | 734 selected, 698 passed, 33 failed, 3 did not execute. Sample failures reported missing EF Core ExecuteDeleteAsync and ExecuteUpdateAsync methods. The full cause requires separate investigation. |
| va-viv | eb4e57e | QA diagnostics contract | 10 passed |

## What the integration run exercises

- Use a disposable clone and local bare remote for the write workflow. Commit in a linked worktree, inspect committed changes as Reviewer and push the approved SHA. Check that the original checkout remains untouched. Separately test in-place editing and the offline Developer option.
- Register projects, discover source references, submit an onboarding proposal and reject access to a different project.
- Load the installed profiles and Hermes tools in new processes. Bind to real Kanban claims. Reject revoked credentials, write attempts from read-only roles and a request to route an investigation to Developer.
- Block a card, restart the worker process, resume the original task and recover the checkpoint. Complete the dependent Analyst, Architect, QA and Developer stages with scripted handoffs.
- Reject Developer self-approval and an unverified handoff. Request review and require the new Reviewer run to supply its own checks and review fields. Add an untracked file to invalidate the approval.
- Open read-only review assignments on all six projects with no publishing, model dispatch or changes to their working trees.

Use the [installation and validation commands](../README.md#installation-and-additional-repositories) to repeat Stackato tests. The application results above also include direct runs of the registered checks. The Stackato test suite does not require every application suite to be green.


## Codex migration checks

The pilot-enabled suite passed 25 tests, including a quota pause followed by an explicit retry without duplicate delivery. All eight installed Hermes profiles invoked their permitted probe through the sessions-only gateway with a loopback model fixture. An isolated home exercised device grant storage, replacement, eight inherited pools, unverified catalogs and exhausted quota with synthetic responses.

The integration suite verified model selection on native Kanban assignments, Developer corrections and critical Reviewer handoffs. It also covered all six onboarding workflows and pushed the approved candidate to a disposable local bare remote.

On 22 December 2026, all eight profiles passed live connection and tool checks through shared OpenAI Codex access. The [live comparison](MODELS.md#benchmark-report) then passed all 16 synthetic cases. The disposable delivery test used scripted workers. The comparison measured individual agents on bounded tasks.
