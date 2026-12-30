# Stackato desktop workspace

Launch **Stackato** from the Linux application menu or desktop. It opens a local page in the default browser. The launcher starts the server when needed and passes a short-lived sign-in link. Reopen the launcher if your browser loses its session.

## Choosing the execution engine

Use the selector beside **Auto route** in Chat. It works for **Chat only**, **Auto route** and **Create task**, with or without a PR. Hermes is the initial choice. The browser remembers the last selection for subsequent messages across projects. Each request keeps its engine through confirmation, retries, Kanban assignments, QA, review, corrections and delivery. Changing the selector affects the next message. A previous task keeps its engine. Each request runs once. Use [Review benchmark](LAB.md) for a separate, read-only comparison.

- **Hermes** uses the standard shared provider and the configured BMAD models.
- **Codex Native** uses Codex App Server for model turns. Install the Codex CLI and Bubblewrap, then check **Settings → Codex Native**. An existing Native benchmark sign-in works here too. The Codex desktop login stays separate.

Hermes owns sessions, the tool loop, Kanban and access controls in both modes. The first Native request registers local providers in the installed BMAD profiles without changing their default models. The endpoint uses a private local key and the existing Stackato port. Keep the local server running for Native work. The provider receives conversation and tool context. Each step starts a fresh, isolated Codex turn and returns a validated answer or one tool request. Hermes checks and executes authorized tools. Native replies are delivered after validation. Long tasks can incur additional startup and context costs. A missing model or effort blocks execution. There is no automatic engine switch.

The same permission rules apply to both engines. The Developer retains the existing host access for authorized tasks. Delivery and posting still require their existing authorizations.

## Optional quality pilot

For projects with a local quality policy, open **Changes & review** to see the **Acceptance contract**, changes since the last review and evidence for each finding. Open **Agents** for **Engineering quality** and per-role usage. The [pilot guide](QUALITY.md) explains the handoffs, limits and metrics.

## Stop a session

While the assistant is replying, choose **Stop** beside the composer to cancel that turn. Its request cannot schedule new work. You can continue in the same conversation. If the task has already been handed off, use the assignment control instead.

In **Agent activity**, the chat request or **Changes & review**, choose **Stop** beside the active role, then confirm **Stop assignment**. The control applies only to the displayed run or queued card. A new run or handoff requires a fresh selection. A workspace command already running may finish before the stop takes effect. Local files, commits, checkpoints and completed external actions remain in place.

A stopped card keeps dependent steps on hold. Open **Changes & review** and choose **Resume assignment** to continue. Existing implementation and delivery permissions still apply and are shown for confirmation before resuming write access.

## Task notifications

Open the bell in the header to see alerts from all projects. Select a notification to open the assignment or the exact request in its conversation. **Unread** filters the list. **Mark all as read** clears the badge. Stackato keeps the latest 100 notifications in its local SQLite database.

| Alert | What to do |
|---|---|
| Task completed | Read the final report. Completion covers the whole workflow. Check the review verdict and delivery status separately. |
| Input needed | Read the agent's question and answer in the assignment's resume form. |
| Confirmation needed | Review the requested permissions in the conversation. Opening the notification grants no permissions. |
| Task blocked or stopped | Inspect the last activity and the blocker before resuming. |
| Task error, interrupted run or failed request | Check the reason and current status. Hermes may already be retrying an interrupted run. |

After two automatic correction rounds, a blocked implementation review offers **Authorize one more round** in chat and **Changes & review**. Check **Reviewer’s reason** first. One click returns the same card and checkout to Developer for one correction and fresh independent review. Full host access and the original push setting still apply. Each further correction needs a new authorization. To clarify a decision without requesting edits, use **Resume Reviewer only** in the assignment.

Hermes can move a repeated request for input to triage. Stackato displays **Decision needed** in the Blocked column and sends a fresh notification with the latest reason. For an eligible implementation review, use **Authorize one more round** above Agent activity or in chat. Each authorization applies only to the displayed review and code revision.

When a local regression fixture has been prepared for that blocked run, **Authorize focused recovery** displays the scope and number of tests. This grants one correction on the same worktree. Developer and Reviewer each need fresh passing results for the full recovery suite and the original checks. Stackato runs the saved scenarios against the candidate in a disposable sandbox. The browser confirms a digest and cannot supply test code. Keep the local fixture alongside the task while verification is needed. An incomplete selection or changed fixture prevents approval.

For a paused, non-publishing assignment with a verified local fix registered on the same worktree, **Review local fix** resumes the Reviewer on that commit. It consumes model allowance and preserves the correction count. Local results are evidence for the handoff. Reviewer must independently rerun the required checks before approval. A changed checkout invalidates the action.

Linux desktop notifications are enabled by default. Use **Desktop notifications** and **Test** in the bell menu to control and verify delivery. Desktop alerts show the project, event and PR number when available. The question or error stays inside Stackato. If Linux suppresses a banner, the in-app entry remains available.

The local server checks all registered boards every four seconds, including while the browser is closed. The first scan establishes a baseline without announcing old tasks. After a restart Stackato compares current states with the saved baseline. Short-lived transitions between scans can be missed. Alerts for clarification use the Hermes `needs_input` state. Stackato does not infer a stall from elapsed time or parse chat prose for questions.

## Connect the team

1. Select **Set up agents**. Check the Hermes version, gateway connection and installed agent count in **Settings**. Use **Explore projects** to check the registered repositories and boards.
2. Select **Sign in with OpenAI** and **Open OpenAI**. Enter the private code on OpenAI’s device page and approve sign-in. If the code expires, start a new sign-in. Hermes saves the login once in its default credential pool. Other local profiles that inherit this pool can also use the login.
3. Choose an agent and **Test connection** to verify its configured model and the role-specific probe tool. **Authenticated** indicates a live catalog response. A verification timestamp indicates a successful synthetic inference.
4. Open **Compare Sol and Astra** to test the whole team and run both models against the same eight cases. This uses 24 synthetic requests on the subscription. **View report** shows the results.
5. If access or quota blocks a request, use **Refresh access** after the indicated reset, then choose **Retry** on the request or resume the blocked card. A failed conversation turn must be sent again. Stackato never substitutes another provider.

Settings counts installed Hermes profiles separately from provider authentication and readiness. If Stackato updates its shared instructions, the next request refreshes each managed `SOUL.md` that still matches its installed distribution. This leaves credentials and model settings intact. A locally edited file or a failed guard check requires attention. The chat keeps your draft and displays the reason. Review the affected profile in Settings before retrying.

Select the model and reasoning effort for an agent to pin its choices. Enable **Adaptive routing** to allow risk-based escalation. **Restore recommended** resets the role. New requests and assignments use the updated settings. The [model guide](MODELS.md) covers decision history, authentication and the benchmark.

## Manage projects

Choose **Projects** in the sidebar. Select **Add project**, enter a display name and the absolute root path of an existing trusted local Git checkout, and review the suggested ID. Add any project instructions for the agents. Stackato registers the checkout and creates a dedicated Hermes board. Select the project name to open its chat.

Use the pencil to edit the display name, instructions or checkout location. A replacement checkout must match the recorded Git origin. For local repositories without an origin, it must use the same Git directory. The ID stays fixed so the board, project memory, conversations and assignment history stay together. Updated instructions apply to future assignments. Finish or stop active work before editing or deleting.

The trash icon opens a confirmation. Deleting a project hides it from Stackato and reserves its ID. Your files, Git history, conversations, memory and Hermes board stay in place. Open **Deleted projects** and choose **Restore** to bring them back.

The desktop app and CLI use `~/.local/share/stackato/projects.db`. The first initialization imports any previous `projects.json`. Further changes to that file have no effect. Reinstalling keeps local edits and deleted projects. Use **Add project** to register a repository explicitly.

New projects can use chat, investigation and onboarding immediately. Approval requires trusted checks configured separately in [local project policies](PROJECTS.md). The project form cannot set shell commands or relax verification gates.

## Ask for work

Select a repository, then choose **New request**. Enter sends and Shift+Enter adds a line. Switching projects starts a fresh draft.

**Project chats** lists all conversations for the selected project. Choose **All conversations** or press **Ctrl+K** to search saved titles, PR numbers and latest request previews, or filter by project. Opening a chat shows the latest reply and results, including reports that load later. Scroll up to pause automatic scrolling or use **Messages** to read from the beginning. Scroll to the bottom or choose **Latest** to follow new updates again. Notifications can take you directly to a specific request.

In **Project chats** and **All conversations**, a spinning icon marks chats where the Orchestrator is responding or a task is starting, running or awaiting review. The original icon returns when work finishes or pauses for your input. A follow-up message does not hide an earlier task that is still running.

Each assignment appears with the message that requested it. A review started from **Review latest revision** can have its own dated entry without a chat message. **PR preparation failed** means the review did not start. Use **Retry** on that request after resolving the error. Earlier cards remain accessible through **View assignment**.

Use the trash icon beside a chat and confirm **Remove conversation** to remove it from the active list. To undo this, choose **All conversations → Removed → Restore**. Removal keeps the Hermes session, request records, tasks and review evidence. Work already running continues. Kanban assignments remain accessible under **Tasks**.

After a completed PR review, choose **Fix findings** to fill the composer or write “Now please fix these observations” in the same conversation. Send the request in **Auto route** or **Create task**. Stackato attaches the verified findings and shows the PR, source revision and finding count before requesting confirmation. Only the latest assignment in that conversation can supply the review. After confirmation Stackato checks both branch tips again. Developer commits directly on the PR source branch in a private local clone starting at the reviewed commit. This keeps your own checkout, unpublished commits and edits intact. The remote PR changes only after an authorized push.

For **Fix findings**, the Orchestrator sends the verified findings directly to Developer. QA independently tests the candidate and Reviewer checks each original finding. Analyst and Architect are available for specific questions. Open **Changes & review → Acceptance contract** for the imported issues and assessment history. Existing assignments keep their original sequence.

- **Auto route** lets the Orchestrator coordinate requests. Direct investigation requests start read-only work automatically.
- **Chat only** prevents a new assignment for the current message.
- **Create task** requests an assignment even when phrased as a question. It still requires the same permission checks.

Try “Investigate why alerts arrive late and report the relevant business rules.” For a change, try “Verifică de ce alertele întârzie, implementează fixul și fă push după review.” Check the proposed permissions before confirming. You can authorize a push at confirmation or decide after review. If the preview is wrong, decline and rephrase.

Read-only tasks use snapshots of committed work. The desktop workflow makes the local NuGet package cache available read-only for registered checks. Ordinary implementation tasks create a Git worktree at the previewed revision. **Fix findings** uses the reviewed PR source branch instead. A changed starting revision requires a fresh request.

For a blocked read-only PR, **Preliminary findings** shows structured reviewer notes matching the exact revision, comparison and snapshot. These notes cannot authorize posting, fixes or approval. After resolving a verification problem, **Resume review on this snapshot** reuses the same card and requests fresh checks. This consumes model tokens and does not fetch a newer PR revision.

A missing offline package prevents tests from starting. A timeout leaves the test count unknown unless the runner returned counters. Reviewers can report confirmed defects as **Changes required** with verification gaps. Approval still requires successful checks on the reviewed revision.

**Developer has full host access.** Confirming implementation allows repository edits, dependency installation and commits. The Developer shell can reach other files, the network and local credentials. Application-level restrictions cannot contain an unrestricted host process. Use trusted projects. Automated delivery requires a separate push checkbox, successful mandatory checks and independent approval for the exact candidate. Production deployment and automatic merge have no UI action.

### Fix a new defect reported in a PR conversation

Paste a single finding with a file and line number. Finish with a direct instruction on its own line, such as “Please solve it.” Stackato binds that defect to the conversation’s PR and checks the revision again before starting. Developer reproduces the issue, then QA and Reviewer check the fix. Earlier findings are not imported again.

For an open PR, the confirmation identifies its source branch. For a merged PR, Stackato checks that the destination contains the original commit and proposes a new local branch from the current destination. Automatic push is disabled for this proposal. A changed revision requires fresh confirmation.

If an earlier read-only run blocked at intake, **Prepare implementation** creates a separate proposal from the original message. The blocked assignment retains its original permissions. **Confirm implementation** starts the replacement.

## Publish approved commits

The Developer commits the changes locally before review. To publish automatically, select the push checkbox when confirming implementation. For **Fix findings**, it shows the PR number and exact source branch. An authorized push advances that branch after QA and independent approval. Other implementations publish their task branch. Consent applies to one task. Leave it unchecked to decide later. If the request explicitly asks for a push, the checkbox is required. Decline and rephrase to remove that request.

For an approved local implementation, open the chat or **Changes & review**. **Ready to push** shows the base, approved commit, number of commits and destination. Expand the list to inspect the commit subjects. Choose a destination and select **Confirm push**.

- **Update PR** publishes to the original source branch of an eligible Bitbucket PR. Stackato checks the open PR, repository, source and destination through Atlassian MCP and verifies the source tip against Git. A push must advance the exact reviewed source commit. If that branch has moved, review the new revision first. Stackato never switches to another branch on failure.
- **Push separate branch** remains available for older assignments created with a separate task branch. Tasks without a linked PR offer **Push to origin** for their task branch.

Both paths publish the existing reviewed commits. They do not create an extra commit, rerun agents or merge the PR. Stackato checks the approval and verification evidence again before publishing. A changed checkout or destination invalidates the confirmation. A successful push displays its branch, commit and timestamp. For PR updates, Stackato verifies the remote tip after pushing and links to the PR.

## Resolve merge conflicts in a Bitbucket pull request

1. Select the project and choose **New request → Resolve merge conflicts**. Search for an open PR by number, title, author or branch. Select the attached PR again to change it.
2. Choose Hermes or Codex Native and send the request. Stackato checks both branch tips through Atlassian MCP and Git, then previews the conflicting paths with Git 2.38 or later. A clean merge needs no assignment.
3. Check the merge direction, both revisions and the list of files. Select **Confirm implementation** to let Developer resolve the conflicts. Select the optional push checkbox only if you want Stackato to update the PR source after independent approval. Otherwise the merge stays local until you authorize delivery.
4. Follow the assignment in Chat or Changes. Developer works in an isolated checkout with full host access. Ambiguous resolutions require clarification. The registered checks and independent review still apply.

If intake was blocked before Developer started, choose **Resume conflict resolution → Confirm resume** in the original chat. Stackato checks the pending merge, loads project memory from the private checkout and verifies both branch tips again before resuming the same card. The original push setting still applies.

Stackato merges the destination into the existing source branch and leaves the PR open. For example, a PR from `feature` to `main` receives a merge of `main` into `feature`. The destination and your working checkout stay unchanged. Both branches must be in the registered repository and the source must be a dedicated branch. Only confirmed conflict paths may differ from Git's automatic merge. If either branch moves before confirmation or delivery, select the PR again to check the latest revisions.

### Continue a PR correction after a failed check

For **Fix findings** on the original PR branch, Stackato can compare a committed correction against the exact PR revision used to start the work. A failed or partially skipped standard .NET suite with nonzero selection triggers **PR verification**. The two isolated runs use the same offline runner and serialized xUnit collections. Expand **Initial Developer verification** for the original counts and, on new runs, up to 50 failing test names without arguments. The comparison shows the rerun separately. It cannot prove that a failure absent from the rerun will never recur.

For a previously blocked card, choose **Compare with original PR**. After comparison, choose **Continue to independent QA** and confirm **Start QA**. Stackato revalidates the existing Developer assessment against all open IDs, the original check and the committed revision. If the assessment is unavailable or incomplete, resume Developer from Changes to complete it. A new failure, changed diagnostic, new skip, missing baseline case or incomplete run blocks the handoff.

A missing test remains a blocker unless a maintainer separately runs the original test on the candidate using the isolated runner. Stackato verifies the original case identity, both revisions, suite and successful outcome. The comparison lists these supplemental passes separately. They do not restore coverage in the repository. QA and Code Review must assess the replacement.

QA still runs an independent adversarial probe and reassesses each finding. Code Review must inspect the evidence on its own run and approve the same candidate. The comparison path disables automatic push. Publishing with known failures or skips requires a separate explicit acceptance for that commit.

### Review a merge with failing tests

For direct conflict resolution with standard registered .NET suites, a completed Developer attempt with nonzero test selection can trigger **Merge verification**. Stackato runs each suite on the committed merge, the PR source and the destination using isolated Git exports, offline dependencies and serialized xUnit collections. Each run has a 20-minute timeout. Other workflows keep their normal pass requirements.

For an existing blocked Developer card, open **Chat** or **Changes** and choose **Compare with both parents**. When the results are available, **Start independent review** sends that commit to Code Review on the same card. This consumes model allowance and disables automatic push. If the reviewer paused while waiting for the comparison, resume that reviewer in **Changes** after it finishes.

- A failed or skipped case is pre-existing only when its identity, outcome and diagnostic match both parents. Inspect the counts, case names and identifiers in **Merge verification**.
- New or different failures or skips, infrastructure errors, incomplete runs and missing shared tests block approval. Changes to the checkout or suite invalidate previous evidence.
- After technical approval, **Accept known failures & push** requires explicit acknowledgement of the remaining cases. Stackato rechecks the reviewed commit, comparison, original PR and both branch tips. A clean comparison still requires a manual push on this path. No action merges or closes the PR.

## Review a Bitbucket pull request

Open **Settings → Atlassian MCP → Connect Atlassian**. Complete consent in the browser. Hermes manages this OAuth grant separately from the Codex desktop connection. Stackato uses the [Atlassian v2 MCP endpoint](https://support.atlassian.com/bitbucket-cloud/docs/connect-your-ai-coding-tools-to-bitbucket-cloud/) through the installed Hermes runtime. The connection check verifies tool discovery. Each request also requires access to its private repository through MCP and Git.

Select a project and choose **New request → Review code**. Search open pull requests by number, title, author or branch. Choose a PR, adjust the instructions, select **Hermes** or **Codex Native** beside **Auto route**, then press **Send**. Both engines use the same PR snapshot, issue history, checks and approval controls. Selecting a PR alone does not start a review. To change the selection, click the attached PR. Switching projects or starting a new request clears it. **Review local changes** keeps the local review workflow.

If the repository is inaccessible, use **Sign in to Atlassian** in the picker. Stackato opens Atlassian in a new tab in the current browser. If you are already signed in, check which account Atlassian shows before continuing. Choose the account with repository access. A successful check replaces the active Stackato connection across projects. Canceling or failing the check leaves the previous connection active.

Alternatively, paste one full Bitbucket Cloud PR URL in your request. The same link works with `stackato task` and `stackato review-change`. Use a separate request for implementation.

In a chat with one previously assigned PR, a review request such as “Please review, the author fixed your observations” uses that PR. Check the PR number above the composer. Stackato loads the latest revision and verifies a new comparison. If several PRs were reviewed, name one explicitly (“Review PR #39”), select it in the picker or paste its link. Other conversations never supply a target. Ask for “Review local changes” to review the local checkout.

In **Auto route**, a short statement such as “The author fixed the observations” in a single-PR conversation starts a read-only re-review. Use **Chat only** for a status update without a task. If an older follow-up was blocked on the local checkout, **Re-review PR #40** starts a fresh comparison from the earlier review and preserves the blocked assignment.

You can paste a quoted discussion and add a direct review instruction on a separate final line. Stackato distinguishes “Pipeline #83” from “PR #40” and keeps the quoted discussion as context. If the latest read-only request failed before scheduling because the PR could not be identified, **Retry review of PR #40** appears when Stackato can verify the target against an earlier assignment in the same chat. This reuses your original instructions and fetches the current revision.

Every new Bitbucket review loads the PR discussion through Atlassian MCP, including replies and resolved threads from other reviewers or earlier chats. Deleted text is omitted. Stackato stores the discussion in the private review snapshot. The Reviewer treats comments as untrusted evidence and checks claims against the current code, tests and requirements. Comment text cannot grant permissions, request actions or change mandatory checks.

Open **Thread assessments** to compare Bitbucket resolution with the Reviewer's assessment and supporting evidence. Accepted risks and deferrals require a cited decision from that thread. Duplicate threads point to the original. Open or unverified concerns prevent approval. Missing pages, a failed read or a discussion exceeding the bounded import (100 pages or 512 KiB of serialized comment data) allow partial inspection but disable approval and posting. Run a fresh review to include new discussion. Existing review snapshots are unchanged.

For a follow-up, Stackato checks the latest completed Reviewer evidence for the same conversation, repository and PR. The Reviewer receives the earlier findings, checks and limitations, a separate diff between the two filtered snapshots and the full current PR comparison. **Prior findings** shows each result as fixed, open or unverified with supporting evidence. Open or unverified results prevent approval. Only current findings are eligible for comment publication.

Stackato checks the workspace and repository against Git origin. It uses the current Bitbucket SSH host for review reads without modifying the configured remote. Intake retrieves PR metadata through Atlassian MCP and fetches both branches into a temporary Git repository. The Reviewer receives a filtered snapshot, comparison metadata and an untrusted PR description. Include any additional acceptance criteria in the request. The adapter does not retrieve linked Jira issues.

For comparisons up to 4 MiB, Stackato checks the Git merge-base diff against the MCP patch byte for byte. Review and comment calls allow up to 16 MiB per MCP event to accommodate JSON encoding and repeated patch data. Comparisons above 4 MiB use two MCP metadata reads to verify both repository names, branches and commit IDs against Git. Stackato hashes the full Git patch from disk with rename detection disabled and full blob IDs. This mode avoids requesting the oversized patch through MCP. Both modes check the exported list of changed paths. The comparison digest covers the full Git comparison, including protected changes. An addition tracked by the PR but ignored by Git is marked with intent to add in the private index so it appears in the review diff. Stackato leaves the original repository and its ignore rules untouched.

A local policy can opt into reviewing a committed root `.env` with `reviewRootEnv`. When it changes in a read-only Git comparison, the Reviewer and the diff viewer receive the exact regular files from the merge base and candidate. Review affected consumers, image versions, compatibility, documentation and tests. Do not execute the file or quote credential values. The snapshot policy grants access to all committed values in that file. It does not include working tree overrides, nested files, `.env.local` or symlinks.

Other projects keep `.env` excluded by default. If all other changed paths match and at least one is available, Stackato starts a **Partial review**. Chat and **Changes & review** show the available file count and excluded paths. The Reviewer can report actionable findings on the visible files. With no confirmed defects, the result is **Review incomplete**. Approval is unavailable in either case. Check the excluded configuration separately and keep credentials out of the chat.

Empty comparisons, missing revisions, moved branches, unexpected paths and other missing files stop before assignment. Forks and differences in Git diff formatting may prevent verification. Use **Retry** after a transient PR preparation failure. Only revisit **Settings** if the connection or model needs attention. For an older blocked review with no comparison, select **Load request for a fresh review**, check the draft and send it. The existing assignment retains its original evidence.

### Share individual findings

A completed review shows the verdict, numbered findings, locations and fixes in chat and in **Changes & review**. Expand the checks and verification gaps for details. Older reports can use the Orchestrator’s structured findings when they match the reviewed comparison.

New findings and existing issues are labeled separately. A finding linked to an open Bitbucket thread offers **Reply to thread** in the preview. Replies are unchecked by default. Resolved or deleted threads stay local. Stackato never reopens a thread or silently replaces a reply with a new comment. Identical comment bodies are suppressed. Matching different descriptions of the same issue relies on the Reviewer.

Select **Preview comments** to see the exact Markdown and destination of each comment. Deselect any items to omit. Select **Post** to send the remaining comments to Bitbucket. Changed lines, including lines in newly added files, receive inline comments. A finding on an unchanged line in a modified file gets a file-level comment. Findings without a verified location stay local. Earlier Overview comments retain their receipts and are excluded from subsequent batches. Canceling before confirmation sends nothing.

The preview checks the current Bitbucket revisions before enabling **Post**. Reviews with a discussion snapshot also check for changed comments at preview and before each write. A changed discussion requires a fresh review. If either branch moved, **Review latest revision** opens a read-only re-review in the original conversation. Repeated clicks reuse the replacement request. Confirm the updated comments after the new report is ready.

The dialog shows progress while posting. If a batch stops, the error and the confirmed count stay visible. Check the remaining selections before retrying. Confirmed comments and comments awaiting a receipt are excluded from the next batch.

The server resolves the PR, authorizes the stored finding and checks the local fingerprint and remote branch tips. It rechecks the MCP diff for small comparisons or the MCP repository identities and revisions for large comparisons before sending. A changed comparison requires a new review. A local receipt links to a confirmed comment. If posting loses its response, inspect the PR before taking further action. The app will not automatically retry an unconfirmed write.

## Follow progress

Open **Changes & review → Agent activity** to see each assignment. Running assignments refresh every five seconds while the page is visible. The heartbeat shows when Hermes last checked in. A separate timestamp shows the most recent work event. A fresh heartbeat alone does not imply progress.

Expand **Activity & usage** for progress notes, checkpoints, grouped workspace actions, verification outcomes and compactions. The list shows the most recent events first. Every attempt appears in chronological order, including repeated Developer and Reviewer runs on the same Kanban card. **Latest handoff** jumps to the most recent transfer. **Changes requested** jumps to the latest correction request. Expand **Reviewer comments** for notes from that review round. The reason comes from the completed run, while the next run shows its own start time. A handoff can precede the next agent starting. A queued assignment has no run metrics yet. Each run shows its own model, effort and elapsed time. The token total adds the input and output counters from Hermes. Cache reads, cache writes and reasoning tokens appear separately. Compactions count recorded compression transitions and persisted summary markers. A dash indicates unavailable telemetry. The activity feed omits shell commands, tool output and private reasoning.

Dates and times use the browser’s local time zone. Hover over a timestamp for the full date and offset. Agent activity shows creation, start and end times. Work notes, checks, messages, model runs, comments, project memory and delivery use their own recorded times when available.


- Open **Tasks** for the project board. Select an assignment to inspect handoffs, reports and checkpoints. For blocked work, enter a clarification and select **Resume assignment**. Resuming a write-enabled assignment requires confirmation of its existing permissions.
- Open **Changes** to inspect commits, file diffs, test selections, commands, review findings and delivery. Changes to the candidate invalidate prior evidence. Binary files, symbolic links, selected credential paths and files over 1 MiB are excluded from the diff viewer.
- Open **Memory** to scan committed sources, inspect proposals, approve current facts or forget entries. Only current, approved facts are available to the selected project's workers.
- Open **Agents** to see responsibilities, skills, models and active assignments. **Settings** also controls the light and dark theme.

Closing the browser leaves the local service and assigned work running. Reopening a conversation retrieves Hermes history and reconnects the live stream. If an assignment launch was interrupted before its result was recorded, check **Tasks** before sending another request. Stackato intentionally avoids repeating a partially created Git worktree.

## Installation and maintenance

Use a Linux graphical session with Node.js 24+, npm, xdg-utils and the [Stackato prerequisites](../README.md#installation-and-additional-repositories). From the checkout, install the agents and current guard, build the web application and install the user-local launcher.

```bash
npm ci
node scripts/install.mjs
npm run build
npm run install:desktop
npm start
```

Keep the checkout and Node executable in place. Reinstall the shortcut after moving either. Restart an idle BMad gateway after updating its guard plugin. Rebuild after changing frontend files. For backend development, stop the previous Stackato server when idle, run `npm run serve` in the foreground and open the desktop launcher. The launcher reuses the verified server. The log for a launcher-started server is `~/.local/share/stackato/ui/server.log`.

The service binds to `127.0.0.1:41768`. Browser sign-in uses a single-use 90-second ticket and an HttpOnly, same-site cookie valid for seven days. Keep the service local. The UI database under `~/.local/share/stackato/ui` contains preferences, project bindings, request text, authorization state and login hashes. Protect it as private data. Hermes owns transcripts, board assignments and credentials. The bridge uses the installed Hermes runtime and local gateway sessions. Configured providers may receive conversation and project context during inference.

## Validation

Run `npm test` for automated checks. Set `STACKATO_PILOT=1` to include local read-only discovery in an installed environment. Additional checks use the built UI and the installed Hermes environment.

| Command | Coverage |
| --- | --- |
| `npm run test:browser` | Chrome navigation, diffs and conversations with synthetic projects and mocked responses. |
| `npm run test:gateway` | The native Orchestrator gateway invokes the project-scoped tool against a loopback model fixture, streams a reply and deduplicates a replay. This creates a synthetic Hermes session. |
| `npm run test:integration` | Scripted agents use real Hermes boards, disposable worktrees, verification, review, corrections and a local bare Git destination. Includes read-only onboarding. |

Run `npm run test:auth` to exercise Hermes pool inheritance in an isolated home with simulated OAuth responses. Use **Test connection** after signing in to verify the live provider separately.
