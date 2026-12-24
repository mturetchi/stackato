# Vivai VA engineering quality pilot

Stackato enables the pilot when a new Vivai VA implementation gets its own Git worktree. It covers `fix-bug`, `implement-feature` and `build`, including routed conversation requests. Existing assignments keep their original sequence. Standalone PR reviews, snapshots and in-place work keep their usual rules. Across projects, **Fix findings** uses the shorter route below when Stackato can bind a completed review to its verified PR revision.

## Follow an implementation

Choose **Vivai VA**, request a fix and inspect the proposed team before confirming. In **Changes & review**, open **Acceptance contract**. The first Reviewer can confirm the proposed test design. Only the final Reviewer can approve a candidate. Each assessment lists the commit, time, owner, evidence and next destination.

## Fix findings

After confirmation, Stackato verifies the source report, finding count, digest and PR revision. The original findings become the acceptance contract, in order as PR1, PR2 and so on. The Orchestrator routes straight to Developer. QA verifies the committed candidate with independent tests. Reviewer checks each finding and the evidence for the exact candidate. Only Reviewer can close the original findings or approve delivery. Push still needs separate authorization.

For a conflicting requirement or design decision, Developer can consult Analyst or Architect once each. The question and answer appear in the assessment history. These consultations do not count as correction rounds. A remaining imported defect goes back to Developer, with repeated failures escalating to Architect. The usual correction limit still applies. A new bug request without a bound review follows the usual project workflow.

## How the team works

1. For new bug fixes and high-risk requests without an attached review, Analyst and Architect identify rules and consumers. QA proposes up to twelve additional criteria with sources and discriminating test cases. Reviewer checks the contract before Developer starts. A contradiction can block implementation.
2. Smaller changes keep their usual planning steps and a standard contract. The [risk policy](../policies/vivai-va-quality.json) checks the request, imported findings and changed paths for scheduling and recovery signals. A newly discovered match adds checks and a QA handoff even on the short route.
3. Developer commits, refreshes context, checks impact and adversarial cases and records evidence for every criterion. Stackato binds each passing check to the current card, run, role and candidate. A change invalidates current verification and approval.
4. For the longer route, QA independently tests the committed candidate in a read-only sandbox. The workspace action with note `qa-test` prepares disposable baseline and candidate trees. It collects Python unittest cases and .NET TRX results in `/tmp/probes`. A passing QA handoff requires at least one test and all selected tests to pass. QA may return a demonstrated defect directly.
5. Reviewer verifies business rules, documentation, implementation and consumers. After a correction, start with the difference since the last reviewed commit, affected consumers and unresolved IDs. Expand to the original baseline for new risks. Every required check still needs a fresh receipt.
6. The same Hermes implementation card moves between owners. Use the destination returned by `stackato_task assess`. Repeated defects go to Architect for an alternative design. Use `assessment.escalate` with `analyst` for conflicting requirements or `architect` for a design issue. Block for a human when the evidence cannot settle a decision.
7. After two automatic corrections, a remaining blocker needs an operator decision. Authorizing one correction preserves delivery permissions and requires fresh verification. Answering a question alone gives no new edit permission.

New observations include a criterion, severity, location, reproduction and origin. Classify them as regressions, previously missed, pre-existing, out of scope or optional. Optional improvements and unrelated minor issues stay in the local backlog. Critical or high risks require resolution or an explicit decision. Preserve IDs on reassessment and record evidence for false positives. QA can close its own findings. The final Reviewer can close findings from either role.

## Measurement and limits

Open **Agents** in Vivai VA for **Engineering quality**. First-pass rate counts approvals reached after one Developer submission divided by approved pilot tasks. Time to approval includes waiting. Regression and previously missed shares use recorded findings excluding false positives. Fixes per correction counts confirmed fixes after the initial submission. Tokens per confirmed fix includes pilot runs across roles and is unavailable when reported usage is incomplete. Earlier runs are shown separately. These metrics describe the recorded sample. Compare similar tasks before evaluating the 50% token reduction target.

The scheduling and recovery suites supplement diagnostics. Test counts alone cannot establish the meaning of an assertion. For retries across upgrades, QA must exercise an old writer followed by a new reader, lost responses, failures before a write and cancellation between attempts where applicable. Document any unavailable dependencies or missing evidence and block approval when required behavior remains unverified.

## Validation

Run `npm run test:quality` for the disposable native Hermes handoff exercise. Run `STACKATO_PILOT=1 npm test` with the six local repositories and package caches available. Run `npm run build` and `npm run test:browser` for the workspace views. The scripted handoff exercise uses a synthetic repository and does not measure model performance.
