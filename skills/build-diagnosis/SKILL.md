---
name: build-diagnosis
description: Diagnose restore, compile, packaging and test-runner failures in an offline snapshot, accounting for missing tools and platform-specific prerequisites.
---

# Find the first failed prerequisite

Compare the project SDK pin, runtime target, lockfiles and CI invocation with the installed tools. Reproduce in a temporary directory and isolate the earliest failed stage. Distinguish a missing package cache, external project, native library or fixture from a compiler error.

For .NET with an authorized cache, restore against an empty local source with NuGet audit disabled and test with --no-restore. Record the first actionable diagnostic, affected target and smallest local rerun. Keep Windows-only or live integration acceptance separate. Do not change dependency versions to make the sandbox pass.
