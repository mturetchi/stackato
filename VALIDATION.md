# Stackato v2 local validation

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

Use the [installation and validation commands](README.md#installation-and-additional-repositories) to repeat Stackato tests. The application results above also include direct runs of the registered checks. The Stackato test suite does not require every application suite to be green.
