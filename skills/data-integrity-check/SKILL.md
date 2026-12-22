---
name: data-integrity-check
description: Check precision, ownership, uniqueness and consistency across storage, cache and messaging boundaries.
---

# Check invariants

Write the invariant with units and ownership keys. Trace conversions through serialization, persistence, caching and event consumption. Check rounding before comparison, missing values versus zero, stale revisions and duplicate deliveries.

Use synthetic records differing in exactly one key, such as broker account, tenant, symbol or source revision. Test a repeated operation and a failed update between two effects. Check the final state as well as the return value. Report the smallest counterexample with the expected persisted values and allowed effects. Follow the repository's data access rules.
