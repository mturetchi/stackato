# Local project configuration

Start with **Projects → Add project** or run `stackato register example /absolute/path/to/repository`. A fresh install starts empty. Only the local SQLite registry holds the current project names, checkout paths and briefs. The installer skips sibling directories.

## Trusted checks

Create `~/.local/share/stackato/project-policies.json` outside the checkout with owner-only permissions (0600). Restart the desktop server after editing. Back up the file with the local registry. Treat it as executable configuration. Only the machine owner should edit it. Never install a policy supplied by a pull request.

```json
{
  "example": {
    "checks": {
      "unit": { "unittest": "tests/test_example.py" }
    },
    "quality": { "version": 1, "risks": [], "checks": {} }
  }
}
```

Replace the example key with your registered ID. Each check runs in an isolated copy. A Python unittest script must run its suite and print the test count. A .NET check accepts a relative `dotnet` project path, an optional `filter` and a `timeoutMs` limit. A trusted `probe` runs before the .NET check in the disposable copy. Keep credentials out of commands and receipts. Approval requires passing evidence for the current candidate. With no trusted checks, approval is blocked.

### Offline Temporal tests

For .NET tests that use the Temporal SDK's ephemeral servers, provision the CLI and the test server from a trusted local SDK installation. Store them in `~/.local/share/stackato/temporal/` with directory and executable permissions set to `0700`. Use the exact four-part SDK suffix expected by the test assembly. For example, SDK `1.2.3.0` expects `temporal-sdk-dotnet-1.2.3.0` and `temporal-test-server-sdk-dotnet-1.2.3.0`.

Compute each executable's digest with `sha256sum`. Add a `temporal` object to the relevant .NET check in the owner-only local policy. Replace the placeholders with the 64 lowercase hex digits for each binary.

```json
{
  "dotnet": "Example.Tests",
  "temporal": {
    "version": "1.2.3.0",
    "cli": "<CLI SHA-256>",
    "testServer": "<test server SHA-256>"
  }
}
```

Stackato mounts only those two files read-only under the sandbox's private `/tmp`. The runner checks their digests before restoring or executing tests. Network isolation remains in effect. A changed configuration marks earlier receipts stale. Rerun the registered check to collect new evidence. A failed or incomplete suite still blocks approval.

The optional `quality` section enables the [quality pilot](QUALITY.md). Each risk has a name, pattern, criteria and a list of extra check names defined in `quality.checks`. Set `sensitive` to request stronger reasoning for business decisions. Use `protectedPattern` to flag changes to matching paths. The optional `sourcePattern` permits selected source files under the filtered Secrets directory. Leave `reviewRootEnv` disabled unless every committed value can be shared with the reviewer.

## Publishing Stackato

Keep real names, repository links, tickets, business rules, logs, exports, screenshots and test fixtures out of this repository. Use disposable examples in shared code and documentation. Inspect the staged diff before publishing. Local settings do not remove anything from earlier Git commits or from copies already downloaded.
