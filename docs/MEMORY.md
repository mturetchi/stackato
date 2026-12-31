# Stackato Memory

## Local setup

Use **Memory → Settings** in the existing Stackato window. The installer downloads [Engram 3.9.0](https://github.com/Gentleman-Programming/engram/releases/tag/v3.9.0) on Linux x64 and arm64. The download URL and SHA-256 for each archive are in [the release manifest](../integrations/engram/manifest.json). On an existing installation, install the npm dependencies, build the UI and restart the desktop service when idle. Choose **Install Engram** if needed. Individual use needs no extra service, database server or model subscription.

1. Choose a project, then **Memory → Project knowledge → New lesson**. Write a short English title and lesson. Use a tracked relative file path for code facts or **@project** for guidance tied to the project brief. Use **Personal** only for preferences safe to expose in every project.
2. Check the proposed lesson and its source in **Pending approval**. Approve it before starting a new conversation. Previously created conversations retain their old memory settings. No historical session is imported or learned from.
3. Start a new investigation in any language your model understands. Open the assignment timeline and expand **Memory & context** under the agent. The learning result appears after the final card, asynchronously.
4. Use **Activity & audit** to rate retrieved project lessons. **Metrics → Memory effectiveness** reports precision on rated examples, usage and latency.
5. Toggle learning independently in **Settings**. Turning off Engram stops optional recall and learning. Tasks, conversation history and required evidence remain available. Legacy source scanning and approvals remain under **Source index and earlier sessions**.

The CLI supports the same local runtime. Lesson IDs have 24 hexadecimal characters. Earlier source entries have 20.

```bash
stackato memory runtime
stackato memory install
stackato memory lessons example
stackato memory show example LESSON_ID
stackato memory approve example LESSON_ID
stackato memory timeline example LESSON_ID
stackato memory invalidate example LESSON_ID
stackato memory forget example LESSON_ID
```

### Trust and storage

Stackato starts short-lived MCP stdio processes in dedicated working directories. Each process receives an isolated HOME and ENGRAM_DATA_DIR. Stackato supplies the project, exposes no raw MCP tool to a model, starts no Engram web server and configures no native cloud sync. Avoid enabling [Engram's own team sync](https://github.com/Gentleman-Programming/engram/blob/main/docs/TEAM-USAGE.md) on managed stores.

Under `~/.local/share/stackato/knowledge/` the personal store lives in `personal/`, and a project store lives in `projects/<uuid>/`. The local `metadata.db` holds project mappings, proposals, lesson versions including text for inspection, source hashes, audit events and learning receipts. Treat the entire directory as private, including the optional team access token. Use protected OS accounts and encrypted storage for sensitive work. An unrestricted Developer shell has the local user's privileges. Guard enforcement covers the Stackato tools and does not sandbox arbitrary host processes.

Recalled text and selected evidence may reach the configured inference provider. Secret and language checks are heuristic. Review private material before sharing it. Invalidate removes a version from recall. Forget hard-deletes that observation in Engram and removes its local entry, references and feedback. Historical counters, independent versions, completed model conversations, backups and explicitly published team versions have separate lifetimes. Local deletion does not withdraw a team publication.

### Execution and learning

Both execution engines use the same assignment-bound Guard. The card instructs the agent to supply English keywords during its normal context call. A second lookup can target a returned lesson ID. Approved observations are retrieved with compact Engram search and then checked in full. Ranking considers identifiers, file matches, search order, role and recency. The optional payload contains at most three lessons and 1,000 estimated o200k tokens. No embeddings are required. Conversational preview can use the original request terms directly. Translation quality depends on the model.

Tracked content is hashed against the relevant Git tree or current assignment files. A missing or changed source excludes the lesson. The assignment retains the objective, PR, revision, handoffs, interventions, findings, earlier notes and verification results independently of successful recall. Memory cannot authorize a write, override a verification failure, satisfy an independent review or authorize publication.

A successful final card can enqueue one additional tool-free analysis using its engine and selected model. A persistent claim prevents retries and duplicate analyses. Interrupted jobs are reported after five minutes. The worker passes filtered checkpoints, handoff summaries, findings and selected check outcomes. It reserves space for engine overhead within a 12,000 input and 2,000 output token target. Reported excess or invalid output discards the response. Provider usage can arrive after generation, so this is not a hard billing cap.

At most five lessons are proposed. Only a deterministic fact about a successful independent check on the same candidate can activate automatically. Generated explanations, inferred procedures and business rules require review. Exact content duplicates are suppressed. Similar titles on the same source flag possible conflicts for a person. An approved replacement retires the previous version. These checks cannot prove semantic equivalence or detect every contradiction.

### Upgrade and recovery

Review updated official checksums before changing the manifest. Settings signals when the installed version differs from the pin. Back up the entire private directory while idle before an upgrade. **Install pinned version** verifies the archive, executable version and a temporary MCP save/update/search/delete round trip. Stackato checks the executable digest on each connection. **Roll back** or `stackato memory rollback` selects the previous tested binary when available. Restore the matching private backup if a future schema change is incompatible. A failed compatibility probe keeps the old selection.

## Optional self-hosted team library

Local agents continue to run on each workstation. A separate Fastify service stores explicitly published versions in PostgreSQL. Use a trusted TLS reverse proxy. The example binds the service to loopback on port 41870 and keeps PostgreSQL off host ports.

1. Configure a public OIDC device authorization client with no client secret. Require HTTPS discovery, signed JWT access tokens with this API's audience, an ID token and a UserInfo endpoint returning current groups. Configure audience mapping in the provider. Use an issuer that can supply fresh group membership to UserInfo.
2. Copy [the example](../deploy/team/.env.example) to a private location outside the repository. Set distinct random passwords, issuer, client ID, audience, scopes and PROJECT_GROUPS. Map each remote project slug to exact group names and roles. Unknown groups have no access. The highest granted role wins.
3. Start the service from the checkout root with Docker Compose. The init script creates a dedicated database role on first boot. The service refuses superuser and BYPASSRLS connections. Back up the volume and manage subsequent password rotation in PostgreSQL.

```bash
docker compose --env-file "$HOME/.config/stackato/team.env" -f deploy/team/compose.yaml up --build -d
```

4. Expose the loopback API through the trusted HTTPS origin. In **Memory → Team library**, enter the origin without a trailing slash and the remote project slug. Complete the device flow in the browser. Reconnect when the access token expires. Disconnect deletes the local connection.
5. A **Reader** can inspect lessons and history. A **Contributor** can select an approved project lesson, preview and edit the outgoing copy, verify the destination and click **Publish to team**. The server receives title, content, category, source path, revision and source hash. Personal preferences are ineligible. **Maintainer** and **Administrator** can inspect audit history, approve pending business rules and withdraw entries. Administrators manage group assignments through the deployment configuration.
6. Every protected request checks the JWT and current UserInfo membership. Library recall filters approved versions locally and revalidates the sources. No local query, raw log or conversation is synchronized. Revocation blocks subsequent reads when the issuer reflects the change. It cannot retract context already sent to a model. Withdrawal retains version history for audit.

## Measurement and validation

Precision counts relevant ratings divided by all ratings for recalled project lessons. Utilization counts checkpoint citations. Repeated searches count identical terms for a role in one task, a proxy for repeat investigations. The dashboard reports run tokens per fully measured approved fix. Subscription pricing and actual monetary cost are unavailable. Reopened findings and correction counts come from recorded workflow data. Blocked project mismatches count Engram search or detail responses outside the requested project. Negative tests exercise cross-project access. A lack of observed incidents cannot establish zero violations.

```bash
npm run benchmark:memory
npm run benchmark:memory -- --embeddings
ENGRAM_TEST_ARCHIVE=/path/to/engram_3.9.0_linux_amd64.tar.gz \
ENGRAM_PREVIOUS_ARCHIVE=/path/to/engram_3.8.0_linux_amd64.tar.gz \
STACKATO_TEAM_TEST=1 STACKATO_PILOT=1 npm test
ENGRAM_TEST_ARCHIVE=/path/to/engram_3.9.0_linux_amd64.tar.gz npm run test:browser
npm run test:integration
```

The optional embedding comparison uses uv and a checksum-pinned local quantized multilingual E5 model. Team tests use disposable PostgreSQL and simulated identities. Pilot tests inspect registered repositories read-only. The upgrade fixture targets Linux x64. A production rollout still needs an end-to-end test with the organization's issuer and reverse proxy.

### Local synthetic baseline

Six English observations, nine positive questions and one unrelated control. Only the first match counts. Curated English keywords are a separate benchmark input, supplied by a human. No live translation is measured.

| Mode | Correct hits | Wrong hits | Precision | Recall |
|---|---:|---:|---:|---:|
| Disabled | 0 | 0 | N/A | 0% |
| Engram with original terms | 2 | 1 | 66.7% | 22.2% |
| Engram with curated English terms | 9 | 0 | 100% | 100% |
| Experimental multilingual E5 at 0.80 | 5 | 2 | 71.4% | 55.6% |

These results describe a small fixture and do not predict production accuracy. Repeat with representative labeled scenarios before adopting embeddings or changing ranking.
