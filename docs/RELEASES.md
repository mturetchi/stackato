# BMAD migration · Unreleased

[BMAD on Hermes](BMAD.md) replaces the original Stackato identities and skills with Core Tools and Method 7.3.0 and Test Architect 4.10.3. The new chat entry point is `hermes -p bmad`. John handles product planning and Winston handles infrastructure diagnosis. Git delivery, Atlassian MCP, Bitbucket and shared Codex authentication remain in place.

# Stackato 3.0.0

## Atlassian MCP reviews · Unreleased

Stackato now resolves Bitbucket Cloud PR links through Hermes OAuth and Atlassian MCP v2. The UI and CLI use the same verified, read-only comparison. Chat and Changes show numbered review findings, file links and suggested fixes. The desktop user can preview and confirm selected Bitbucket comments. Timestamps show when work was created, started, reviewed and completed. Older blocked requests can reopen for a fresh review. See [Bitbucket setup and limits](UI.md#review-a-bitbucket-pull-request).

## Desktop workspace · Unreleased

The [Linux application](UI.md) adds project-bound Hermes conversations, a live Kanban view, review and delivery evidence, Git diffs, project memory controls and shared OpenAI device sign-in. Existing CLI commands share the assignment services. Refresh the installed guard with the Stackato installer and restart idle Orchestrator sessions when upgrading. The desktop application adds a Node.js 24+ requirement and a local web build.

## Codex routing · Unreleased

Eight managed profiles now use OpenAI Codex. The [model policy](MODELS.md) selects a model and reasoning effort for chat, Kanban assignments, review and corrections. The installer updates managed fields while retaining unrelated Hermes settings. The previous Copilot plugin is removed from managed enablement. Existing credentials remain available for rollback.

## Native Hermes agents

The eight agents now have individual distributions in the historical agents directory. Hermes installs each distribution in a profile home and starts it by profile name. The same Orchestrator supports interactive requests and Kanban intake. The twelve shared skills are packaged by role. Machine-specific plugin paths are generated locally. Credentials, sessions and task data stay outside the checkout.

The [workflow definitions](../workflows/routes.json) retain direct commands. The new `task` command gives the Orchestrator a choice of workflows based on the requested permissions. Independent review uses the Developer card. A final Orchestrator card follows the specialists and checks evidence before reporting. `stackato progress PROJECT CARD` reads Hermes handoff summaries, active assignments, recent checkpoints and delivery status. Returning for corrections is limited to two rounds. Only an explicitly requested, independently approved commit can be pushed by the delivery workflow.

## Upgrading from v2

1. Close active sessions and record board IDs and pending tasks. Make a private, matching backup of the Hermes tree, local Stackato data, source revision, launchers and any external agent homes. Include credentials, sessions, memory, databases and SQLite sidecars. Quiesce writers before copying.
2. Follow the [Hermes stable update procedure](https://hermesagent.com/docs/getting-started/updating). This release was tested with [Hermes v1.0.8](https://github.com/NousResearch/hermes-agent/releases/tag/v1.0.8). Verify both the installed commit and `hermes --version`.
3. Run `node scripts/install.mjs` from the Stackato checkout. Retain its location. The launcher and plugin use the source tree at runtime. Review any local configuration overrides and verify model access for each agent. Use the shared OpenAI sign-in in Settings.
4. Run `stackato doctor`, compare card IDs, owners and statuses, and test a synthetic local chat before submitting real requests. Check the [validation record](VALIDATION.md) for the difference between workflow checks and project test suites.
5. If migration fails, stop the affected gateway and workers. Move the failed installation and data aside together, restore the matching backup to its original paths, and restore the previous Stackato source and launchers. Check database integrity, card IDs, memory, profile homes and gateway health before releasing any pending work. Never use the old executable against partially migrated state.

## Operational limits

- Romanian and English are supported for requests. Permission detection is conservative and rule-based. Inspect `--preview` for a new phrasing. Use a direct command for precise scope.
- Worktrees allow unrestricted host commands for the Developer. An unrestricted shell can bypass a workflow policy. Use `--snapshot` to run untrusted code offline. No automatic merges, deployments or tracker operations are configured.
- Local session gateways run Kanban without starting messaging adapters. An already running gateway retains its own configuration. Completion appears on the board. Stackato does not send unsolicited notifications.
- The interactive tool requires the original local user turn and accepts one project at a time. Separate chat sessions keep unrelated conversation histories apart. Use the project and card ID to follow an existing request.
