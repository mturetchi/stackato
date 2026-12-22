---
name: dependency-review
description: Evaluate dependency, runtime and distribution changes against lockfiles, consumers and the actual deployed version.
---

# Check dependency compatibility

Compare direct requirements, lockfile resolution, transitive changes and runtime constraints. Identify newly introduced build steps, native dependencies and generated outputs. For Hermes, distinguish repository definitions from the installed release.

Locate changed interfaces and test an existing caller in the approved environment. Check downgrade behavior and reproducibility from a clean cache when available. Report unavailable registry data as unknown. Never run an installer against the host or publish packages.
