---
name: migration-review
description: Review schema and persistence changes for compatibility across application versions, backfills and rollback without applying a migration.
---

# Review schema transitions

Read repository migration ownership rules before inspecting the diff. Identify the DbContext, owner, target provider, model snapshot and readers sharing the table. Keep protected migration files untouched.

Trace existing nulls, duplicates and maximum values through the change. Check index uniqueness across tenants and how a partial backfill resumes. Compare old readers with new writes and new readers with existing records. Explain any destructive step and recovery requirement.

Report the deployment order, evidence and any manual scaffold command required by project rules. Never connect to a shared database or apply a migration.
