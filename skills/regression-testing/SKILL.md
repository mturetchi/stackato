---
name: regression-testing
description: Select and verify discriminating regression cases when behavior changes, including time boundaries, state transitions and replay.
---

# Demonstrate the difference

Choose a counterexample that would pass a plausible incorrect implementation. For a threshold, test just below, exactly at and just above in the native precision. For a retry, simulate a lost acknowledgement after persistence and inspect the effect count.

Run the counterexample on the original behavior when available and on the current candidate. Preserve the failure message and explain why the fix changes it. Check neighboring unaffected cases. Only Developer may persist new tests.

Use the registered check operation for mandatory evidence. Identify additional cases outside its filter. Record the executed count and distinguish skipped, failed, blocked and passed cases.
