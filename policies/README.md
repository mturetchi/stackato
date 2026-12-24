# Stackato v3 policy coverage

These controls apply to the eight managed Hermes profiles under one trusted Linux account. The launcher, plugin, local registry, Hermes process, profile configuration and check definitions are trusted host components. A person with account access can modify them. Real Git tasks grant the Developer a host shell as that user, including access to the network, local files and Git credentials. The role and claim controls below govern Stackato tools. They cannot contain an unrestricted host process. Use snapshot mode for untrusted code. Use separate accounts and Hermes homes when organizations must be isolated.

| Policy | Coverage | Implementation and limits |
|---|---|---|
| project-isolation | Enforced for task tools | Match board, task, active run, claim lock, expiry, assignee, canonical workspace and locally registered card. Select memory by verified project. |
| workspace-scope | Partial | Host Developer commands start in the assigned checkout. Bubblewrap scopes read-only and snapshot commands. Inspect file content, modes, symlinks, new files and protected migration paths. |
| least-privilege | Role-based | Only the authorized Developer can persist edits. The Orchestrator chooses among permitted routes. A local chat turn can start intake and inspect only its named project. Legacy ask routes one read-only child. Restrict native tools and card transitions. |
| trusted-configuration | Partial | Host plugin, checks and registry live outside snapshots. A host Developer process runs as their owner. |
| model-access | Partial | The installer selects the provider and model. Operator must authorize project disclosure and control any Hermes overrides. |
| network-access | Enforced in sandbox | No external network inside the sandbox. Host Developer commands have normal network access. Hermes itself needs its configured inference connection. |
| secret-protection | Partial | Filter common snapshot credential paths and suspicious memory notes. No guarantee for arbitrary embedded data. The optional read-only NuGet cache is shared. |
| production-deny | Enforced in sandbox | No production credentials provided, no host sockets, no service connectors or infrastructure actions. |
| git-safety | Mode dependent | Real worktrees share refs. In-place tasks modify the current checkout. The automatic push uses an explicit reviewed SHA and a non-forced branch refspec. Snapshots have a private index and no remote. |
| external-approval | Partial | Automatic branch delivery requires explicit push language at task intake or --push. Direct Developer shell commands can push using the account’s Git access. No automatic merge or deployment. |
| quality-gate | Enforced for Stackato acceptance | Require independent role, current registered checks and four review dimensions. Reviewers determine domain adequacy and additional checks. External CI and native approvals remain separate. |
| execution-limits | Partial | 120 seconds per workspace call, 30 minutes per card run, block on first worker failure, at most two automatic correction returns. Each additional return requires explicit consent for the blocked review and candidate. No monetary budget enforcement. |
| memory-retention | Partial | Manual approval and deletion, stale-source suppression. No automatic expiry. Deleting knowledge leaves existing cards, logs, copies and past sessions intact. |
| audit-log | Local | Task events, checkpoints and results outside the candidate. Local files can be changed by the account owner. Shell output is omitted from Stackato events. |

## Lifecycle

| Event | Trigger and effect |
|---|---|
| project.opened | Initialize the candidate fingerprint and protected paths. |
| task.created | Record the card, role and parent before releasing the first stage. |
| task.resumed | Refresh candidate state before unblocking. |
| agent.beforeStart | At the first guarded operation of a run, resolve role skills and record the run. |
| tool.beforeCall | Check the live claim and scope for task operations and allowed Kanban calls. |
| tests.afterRun | Record trusted command, filter, count, exit status, fingerprint and outcome. |
| review.requested | Log a successful independent handoff after the Developer gate. |
| task.blocked | Preserve task state on a successful native block. Hermes also tracks worker failures on the board. |
| task.completed | Record the completed run and activate any valid pending review receipt. |

The task directory also records candidate.changed, review.returned and git.push. The task.blocked event covers a worker explicitly parking a card. Hermes owns recovery from crashes and timeouts. A completed Kanban card alone provides no Stackato approval. Inspect the current evidence before relying on an earlier review.
