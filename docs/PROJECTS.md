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

The optional `quality` section enables the [quality pilot](QUALITY.md). Each risk has a name, pattern, criteria and a list of extra check names defined in `quality.checks`. Set `sensitive` to request stronger reasoning for business decisions. Use `protectedPattern` to flag changes to matching paths. The optional `sourcePattern` permits selected source files under the filtered Secrets directory. Leave `reviewRootEnv` disabled unless every committed value can be shared with the reviewer.

## Publishing Stackato

Keep real names, repository links, tickets, business rules, logs, exports, screenshots and test fixtures out of this repository. Use disposable examples in shared code and documentation. Inspect the staged diff before publishing. Local settings do not remove anything from earlier Git commits or from copies already downloaded.
