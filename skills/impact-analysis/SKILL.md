---
name: impact-analysis
description: Trace a proposed change through callers, persisted data, consumers, documentation and tests before estimating its scope or reviewing compatibility.
---

# Map observable impact

Start from the accepted rule and the entry point. Search for serialized names and configuration keys as well as symbol references. Trace both the normal path and the first failure after a write or message send.

For each affected boundary, record the producer, consumer, prior behavior, proposed behavior and smallest check that could distinguish them. Include unchanged readers, examples and diagrams. For workflow replay, identify histories that predate the change. Mark inaccessible external consumers as unverified.

Hand off the smallest compatible change, affected paths, checks and unresolved product choices. Keep unrelated refactoring separate.
