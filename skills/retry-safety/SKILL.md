---
name: retry-safety
description: Check retry, reconnection and recovery semantics for workflows, webhooks and other external effects.
---

Identify the operation, durable identity, owner and allowed number of effects. With synthetic data simulate interruption before the effect, after it but before acknowledgment, and during recovery. Compare attempts, side effects and recorded final state separately. Check concurrent replay, cancellation, and legacy continuations when relevant. Never repeat a real external action for diagnosis.
