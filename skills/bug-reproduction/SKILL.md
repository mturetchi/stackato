---
name: bug-reproduction
description: Reproduce a defect locally from synthetic inputs and distinguish environment failures from a violation of the documented rule.
---

# Isolate the failure

Derive the expected observation from a source before running the example. Pin time, ordering, tenant and revision where relevant. Reduce the case until removing one input eliminates the failure. Pair it with a nearby passing control.

Use a disposable copy for a temporary probe. Capture the failing assertion, the observed result and the exact invocation. A restore error or absent fixture leaves reproduction unresolved. On a fix-bug QA stage, hand a demonstrated failure to Developer with a regression assertion. Block if the intended outcome cannot be established.
