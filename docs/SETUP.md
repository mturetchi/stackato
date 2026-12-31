# Set up Stackato on Linux

This guide takes you from a clean checkout to a read-only investigation in a sample Git repository. You can finish steps 1–3 without a model login, a Bitbucket account or a private project. The installation downloads dependencies. The preview makes no model requests.

Already using Stackato v3? Read the [migration instructions](BMAD.md#one-time-migration-from-v3) before changing your installation.

## 1. Check the prerequisites

Use a Linux desktop with a browser and a regular user account. Install [Node.js 24 or newer with npm](https://nodejs.org/en/download), [uv](https://docs.astral.sh/uv/getting-started/installation/) and [Hermes Agent](https://hermesagent.com/docs/getting-started/installation) **1.0.8 or newer**. This guide was tested with Hermes 1.0.8. Use the default Hermes home (`~/.hermes`) for this account.

On Debian or Ubuntu, install the remaining system packages.

```bash
sudo apt update
sudo apt install git tar python3 python3-yaml bubblewrap xdg-utils xdg-user-dirs libnotify-bin ripgrep
```

Run everything below as your regular user. Check that the same terminal can find the tools.

```bash
export PATH="$HOME/.local/bin:$PATH"
node --version
npm --version
uv --version
hermes --version
python3 -c 'import yaml' && echo "PyYAML available"
command -v git tar xdg-open xdg-user-dir
test -x /usr/bin/bwrap && echo "Bubblewrap installed"
```

If a command fails or Node is older than 24, fix that prerequisite first. Bubblewrap needs working user namespaces for read-only workspaces.

## 2. Install the team and desktop app

Choose a permanent location for the checkout. The launcher and agents use it at runtime. The following commands assume a new directory named `stackato` in your home directory. Run each command in order and stop if one fails.

```bash
cd "$HOME"
git clone https://github.com/mturetchi/stackato.git
cd stackato
npm ci
node scripts/install.mjs
npm run build
npm run install:desktop
stackato doctor
```

The installer downloads pinned BMAD modules, Python dependencies and the verified Engram binary on supported Linux systems. [Stackato Memory](MEMORY.md) explains the optional team service, local storage and the additional learning call after new tasks. Open **Memory → Settings** to retry installation or disable learning. It creates a CLI link in `~/.local/bin` and installs [eight Hermes profiles](BMAD.md) for seven team members. Independent code review has its own profile. The desktop installer adds **Stackato** to the application menu and creates a shortcut if a desktop directory exists.

Look for eight profile lines starting with `OK` and `OK Bubblewrap read-only workspace`. On a new account, `unauthenticated` and `WARN No configured provider login detected` are expected until step 4. An empty project list is normal.

## 3. Try a local project without using tokens

Choose **one** option. Stackato stores project registrations in the local SQLite database `~/.local/share/stackato/projects.db`. It does not scan neighboring directories.

### Option A · Use a sample repository

This creates a local repository with one commit, one Python test and no remote. Use an unused project ID `example` and a new directory. The sample stops if that directory already exists.

```bash
(
  set -e
  mkdir "$HOME/stackato-example"
  cd "$HOME/stackato-example"
  git init -b main
  mkdir tests
  cat > tests/test_example.py <<'PY'
import unittest


class ExampleTest(unittest.TestCase):
    def test_total(self):
        self.assertEqual(sum([2, 3]), 5)


if __name__ == "__main__":
    unittest.main()
PY
  printf '# Example\n\nRun python3 tests/test_example.py to test the project.\n' > README.md
  python3 tests/test_example.py
  git add README.md tests/test_example.py
  git -c user.name=Example -c user.email=example@example.invalid commit -m "Add sample test"
  stackato register example "$PWD"
)
stackato projects
stackato task example "Investigate the repository structure and summarize the README." --preview
```

Expect `Ran 1 test`, `Registered example`, and a preview showing `stackato-example`, `investigate` and `read-only`. The preview creates no task. You can now open the same project in the app.

### Option B · Register an existing checkout

Open **Stackato** from the application menu. Choose **Projects → Add project**. Enter a display name and the absolute path to a trusted Git repository root with at least one commit. Check the suggested project ID before saving. The ID stays fixed for the board, memory and history.

To preview the route from a terminal, replace `PROJECT_ID` with the ID printed by the first command.

```bash
stackato projects
stackato task PROJECT_ID "Investigate the repository structure and summarize the README." --preview
```

## 4. Connect OpenAI and send your first request

1. Open **Stackato** from the application menu or run `npm start` in the Stackato checkout. The launcher opens [the local app](http://127.0.0.1:41768) with a single-use sign-in link. Reopen the launcher if your browser session expires.
2. In **Settings**, check the Hermes connection and installed profile count. Choose **Sign in with OpenAI → Open OpenAI**. Enter the device code on OpenAI’s page and approve access. Keep the code private.
3. Select **The BMad Agent** and choose **Test connection** to verify inference and the probe tool. A successful test shows a verification timestamp. This step and live requests use your model allowance.
4. Select the project, choose **New request**, leave **Auto route** selected and send the following message.

> Investigate the repository structure and summarize the README.

Follow **Agent activity** and open **View assignment** to see the handoffs. For the sample, look for a report that identifies `python3 tests/test_example.py`. For a conversation without a new assignment, select **Chat only**.

Hermes stores the OpenAI login in its default credential pool. Other local profiles that inherit this pool can use it. The Codex app login is separate. Check [model access and quotas](MODELS.md) if a selected model is unavailable. Live work sends prompts, relevant project context and selected tool output to the provider. Only use repositories you have permission to share.

## 5. Enable additional workflows when needed

- **Verification and approval.** Follow [trusted checks](PROJECTS.md#trusted-checks) to configure `~/.local/share/stackato/project-policies.json` outside Git. The sample above matches the example policy. Restart the desktop server after editing. Approval requires passing checks for the exact candidate.
- **Implementation.** Review the proposed permissions and delivery branch before confirming. Developer commands run with your Linux account’s full host access, including network and Git credentials. Read the [workspace permissions](UI.md#ask-for-work) before authorizing edits or push.
- **Bitbucket reviews.** Use a checkout with a Bitbucket `origin`. Run `git ls-remote origin HEAD` inside it to check Git access. In **Settings → Atlassian MCP**, select **Connect Atlassian**, complete consent and choose **Check access**. Git and Atlassian use separate credentials. Select **New request → Review code** and choose a pull request. [Posting findings](UI.md#share-individual-findings) requires confirmation.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `stackato: command not found` | Add `$HOME/.local/bin` to your shell’s PATH and reopen the terminal. Check that the original checkout is still in place. |
| Installer reports an existing unmanaged profile | Inspect the [profile names](BMAD.md) and back up the existing installation. Avoid deleting profiles that hold sessions or credentials. |
| Bubblewrap check fails | Verify `/usr/bin/bwrap` exists and your distribution permits Bubblewrap to create user namespaces. Check local administrator policy. |
| The launcher does not open | Run `npm run build` from the checkout, check that port 41768 is free or already serving this installation, and inspect `~/.local/share/stackato/ui/server.log`. |
| Agents are installed but cannot answer | Run `stackato doctor` for local checks. Use **Settings → Refresh access** and **Test connection** to check model access. |
| A Bitbucket repository is missing | Verify repository permissions for the selected Atlassian account and check Git access separately. The MCP connection check only confirms tool discovery. |

See [project management](UI.md#manage-projects) to remove the sample from the workspace. Removal preserves the local checkout and history. For maintenance, see [BMAD updates](BMAD.md#updating) and [developer validation](VALIDATION.md).
