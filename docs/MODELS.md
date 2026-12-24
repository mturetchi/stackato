# Stackato model policy and initial comparison record

## Recommended settings

The original v3 comparison predates BMAD. John uses the same baseline as Mary pending a separate benchmark. All roles use the Hermes provider `openai-codex`. Sol means `gpt-6.2-sol` and Astra means `gpt-6.3-astra`.

| Role | Model | Effort | Why | Synthetic case |
|---|---|---|---|---|
| Orchestrator | Sol | high | Frequent coordination and permission checks | Route English and Romanian instructions |
| Architect | Astra | xhigh | Trace dependencies and competing explanations | Find a unit mismatch across layers |
| Analyst | Astra | high | Reconcile business rules with conflicting sources | Resolve a two-person approval rule |
| Developer | Astra | xhigh | Implement and verify a bounded change | Supply a corrected function for a disposable worktree |
| Reviewer | Astra | xhigh | Independently verify implementation and consumers | Detect missing-value and timing defects |
| QA | Sol | high | Run focused repeatable checks | Detect rounding errors near a synthetic boundary |
| Designer | Astra | high | Analyze interaction and recovery states | Identify focus and draft-loss problems |
| John | Astra | high | Scope a product request | Identify archive access and recovery requirements |

## Runtime policy

Role defaults live in [models.json](../bmad/models.json). The [central routing logic](../scripts/models.mjs) combines workflow, project, request, changed component names at handoff and prior failures. It normalizes Romanian diacritics. Chat uses a per-turn gateway override. New assignments use native Kanban model, provider and reasoning controls. Model selections and reasons are recorded in the project assignment. Inspect **Changes → Model history** for each run, available token counts, duration, errors and any observed model mismatch.

Routine classification and verification use Sol medium. Routine investigation uses Sol high. Complex QA uses Astra high. Financial, identity, concurrency and cross-service work normally uses Astra xhigh. Critical and returned reviews use Astra max. The Developer and Reviewer share one card but receive independent choices on each transition. A correction returns to the Developer configuration. An explicit escalation or repeated check failures can raise effort for the next run. Blocking and resuming preserves the original permissions and correction limit.

A manual selection pins the role unless adaptive routing is reenabled. A pinned selection takes precedence over automatic escalation. An external change to a managed card override prevents Stackato from silently replacing it. Existing held tasks keep their current state. Historical runs without model records show unknown values. No model substitution is triggered by an unavailable service.

## Authentication and maintenance

The desktop device flow uses the installed Hermes OAuth functions and the default native credential pool. The browser sees only the short-lived user code and approval URL. Stackato profiles disable external login adoption. A new sign-in replaces the UI's previous shared entry. Keep the Hermes data directory private. Other local Hermes profiles may inherit the shared login. The separate Codex application stays independently signed in.

Keep a private backup of the managed profile configurations, distribution manifests, credential stores, UI database and Kanban boards before changing provider configuration. The installer compares provider and model as a pair against the previous distribution and preserves unrelated local changes. Preserve credentials during rollback. Restore the matching managed profiles and distribution metadata while idle, then restart the corresponding gateway. Do not overwrite boards that have advanced.

The service exposes provider status, live model discovery, account windows, device login and cancellation under `/api/providers`. Per-agent model and test operations use `/api/agents/:role`. Assignment history is available at `/api/tasks/:id/models`. A cached model name cannot confirm entitlement. Missing usage information stays unknown.

## Benchmark report

The first live comparison completed on 22 December 2026 at 14:11:51 UTC. All eight profiles passed their connection checks. Both models passed every synthetic case with zero missed findings and zero false positives. The model names, token counts and one tool call per case match the Hermes session records.

| Model | Correct | Tool checks | Total seconds | Reported tokens | Faster on |
|---|---:|---:|---:|---:|---|
| Sol | 8/8 | 8/8 | 53.246 | 25,862 | QA, Analyst, Designer, DevOps |
| Astra | 8/8 | 8/8 | 51.228 | 25,737 | Orchestrator, Architect, Developer, Reviewer |

Keep the role defaults. Each role contributed one pair, Sol always ran first, and both models scored perfectly. The 2.018-second aggregate difference provides little evidence for changing routing. Before switching a role, alternate model order across repeated cases with harder examples, including unprompted defect discovery and multi-step tool use. Measure accuracy and tool compliance first, then compare typical latency and reported usage.

In **Settings → Compare Sol and Astra**, select **Run comparison**. Eight synthetic model and tool checks run first. The comparison then runs both models on the same eight fixtures at each role's recommended effort. It does not send repository files. The Developer function runs against independent boundary checks within a read-only sandbox in a disposable Git worktree. Each other case uses a closed set of labeled findings. The report counts missing and unexpected findings separately and checks that the role used the permitted probe exactly once.

The English report is written to `~/.local/share/stackato/ui/model-benchmark.md` after each sample and can be opened in Settings. The command `npm run benchmark` runs only the sixteen comparison cases. Durations are wall-clock measurements. Tokens come from the Hermes session record when available. A single sample per model is a diagnostic, and changing a role requires a separate decision.
