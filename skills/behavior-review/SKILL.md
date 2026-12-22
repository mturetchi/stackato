---
name: behavior-review
description: Independently review a diff, pull request, or existing workflow against requirements, documentation, implementation, and evidence. Use for technical review, business rules, side effects, and compatibility.
---

# Review code, documentation, and business logic

Work in an independent session. Read only the authorized project. Leave the candidate unchanged, request checks in a separate copy, and record findings on the card. Do not publish, approve on a human's behalf, or change the state of external systems.

## 1. Identify the review target

- Record the project, author, reviewer, request and its revision, base, and candidate SHA. For local changes, use a fingerprint of the entire change, including new files. For an audit without a diff, identify the revision and workflow under review.
- If you contributed to the implementation, request another reviewer. Read the original sources before the author's explanation. Load the rules for the repository and affected directories, applicable contracts, approved decisions, and mandatory checks.
- In a PR workflow, retain the project's native checks, independence requirements, and publishing rules. This report supplies evidence for that process.

## 2. Establish the expected behavior

Extract affected rules from the accepted request, applicable decisions, and published contracts. Record the exact source and version for each rule. Express the rule in observable terms.

> Given the initial state, when the actor performs an action under the stated conditions, what final state and permitted effects should follow? Which effects are forbidden?

Distinguish approved rules, observed behavior, and hypotheses. When sources differ, check their dates, scope, versions, and any explicit decision that superseded a rule. An old test or a simultaneous change to code and documentation cannot establish approval of a new rule on its own. If an unresolved choice changes the user-visible outcome, present both possible outcomes and one specific question to the decision maker through the project's designated channel. Continue the rest of the review.

## 3. Trace each rule in both directions

1. **Documentation.** Follow the promise in the canonical document through affected examples, diagrams, contracts, configuration, and operating instructions. Include unchanged documents. Check the meaning of defaults, units, thresholds, and exceptions. For a documentation-only change, compare the claims with the version described. Distinguish plans from shipped features.
2. **Code.** Compare the base and candidate. Trace the input through validation, authorization, domain logic, persistence, events, consumers, and the visible outcome. Inspect error paths. For each new effect, identify the rule that justifies it. Report any pre-existing issue separately with evidence that it was present at the base revision.
3. **Business logic.** Check permitted and forbidden branches. Test immediately below, at, and above a boundary. For state transitions, check invalid transitions, cancellation, and resumption. For external effects, simulate failure before and after the effect. For access changes, verify a different role or tenant with synthetic data. Select only relevant cases.
4. **Evidence.** Derive the expected result from the source before reading the assertion. Compare tests, fixtures, filters, and CI with the base. Look for disabled tests, weakened conditions, and mocks that skip the actual decision. Record the command, revision, selected test count, result, and scope of the evidence. A filter that selects zero tests provides no evidence.
5. **Counterexample.** For each changed rule, find the smallest input that would distinguish a correct solution from a plausible incorrect one. Ask the runner to execute it against the base and candidate when possible. If execution is unavailable, distinguish conclusions supported by static analysis from behavior that remains unverified.

For simple local changes, focus on the affected contract. Extend the review to consumers and negative cases when a change crosses module boundaries. For permissions, sensitive data, money, external contracts, or effects that are difficult to reverse, also verify recovery, compatibility, and required approvals. Request independent QA evidence when it could change the verdict.

## 4. Deliver the verdict

Lead with findings ordered by impact. For each finding, give the exact location, rule source, minimal input, expectation, observed or inferred outcome, impact, and the check that will demonstrate a fix. Separate defects, questions, and optional recommendations. Keep stylistic preferences out of defect reports.

| Rule and source | Affected documentation | Code and consumers | Case and outcome | Conclusion |
|---|---|---|---|---|
| Verifiable reference | Page and section, or why it does not apply | File, symbol, and line | Executed check, static analysis, or missing evidence | Satisfied, violated, ambiguous, or unverified |

Issue one verdict for the reviewed version using the AutoDev vocabulary.

- **`request changes`** when a defect is demonstrated, a requirement is violated, or a mandatory check is missing. For an environment blocker, name the responsible party and the check to rerun. Request code changes only when justified.
- **`escalate`** when an unresolved product decision determines the correct behavior or reviewer independence cannot be ensured. If confirmed defects also exist, list them and keep acceptance blocked until all issues are resolved.
- **`approve`** only when the affected rules have sufficient evidence, all mandatory checks passed on the candidate, and no blockers remain. An audit without a candidate provides conclusions limited to the reviewed workflow and cannot authorize publication.

For each new revision, verify the resolution of every finding and check for additional effects. Revalidate changed sources, rerun affected checks, and issue a new verdict. Report limitations even when you find no defects.
