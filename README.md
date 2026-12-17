# PostgreSQL NFS volume migration

This project rewrites the NFS server and path of a database StatefulSet and its backup CronJob, opens a pull request, and then applies that change on the cluster. One configuration file covers a single move or several: two sources to two destinations, two sources to one destination, and the same for `pg_extra`.

Run it from this directory. `prepare-migration` edits your local clone of the manifests repository. `apply` connects through SSH and runs git and kubectl on the host named in `TARGET_HOST`.

## Prerequisites

Anyone on the team can prepare a machine and run the script once the databases are listed in `list_of_DBs.txt`.

| Tool | Notes |
|---|---|
| Node.js 24.14.0 | Runs the TypeScript scripts. |
| pnpm | Installs dependencies and runs the two commands. |
| bash | The scripts send their shell steps to bash. |
| git | Updates the default branch, commits the migration branch, and pushes it. |
| GitHub CLI (`gh`) | Opens the pull request. |
| yq 4 (Mike Farah) | Rewrites the NFS server and path in the manifests. |
| OpenSSH client | `apply` reaches the cluster through the jump host. |

`jq` is not used. Do not install the Python package named `yq`: that one is a wrapper around `jq` and does not accept `yq eval`. The script needs the Go binary from [mikefarah/yq](https://github.com/mikefarah/yq). `yq --version` must mention `mikefarah` and a 4.x version.

### Install

Node.js has to be 24.14.0. The commands below use nvm so Ubuntu and macOS install that exact version.

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
# open a new shell, then:
nvm install 24.14.0
nvm use 24.14.0
node --version
```

pnpm comes with that Node through Corepack:

```bash
corepack enable
corepack prepare pnpm@12 --activate
pnpm --version
```

Git and the OpenSSH client:

```bash
# Ubuntu
sudo apt update
sudo apt install -y git openssh-client

# macOS
brew install git
# ssh is already installed
```

GitHub CLI. `prepare-migration` runs `gh pr create`, so `gh` needs a token for the account that can open pull requests on the manifests repository.

```bash
# Ubuntu
sudo apt install -y gh

# macOS
brew install gh
```

`gh auth login` stores credentials for later commands. A token in the environment is the other option, and it takes precedence over those stored credentials.

| Host | Variable | Also accepted |
|---|---|---|
| github.com, or a `ghe.com` subdomain | `GH_TOKEN` | `GITHUB_TOKEN` |
| GitHub Enterprise Server | `GH_ENTERPRISE_TOKEN` | `GITHUB_ENTERPRISE_TOKEN` |

For Enterprise Server, also set `GH_HOST` to the hostname, for example `github.example.com`. Without it, `gh` assumes `github.com` and ignores `GH_ENTERPRISE_TOKEN`.

Create the token while logged in as the user that owns or can write the repository:

- github.com, classic token: [github.com/settings/tokens/new](https://github.com/settings/tokens/new). Enable the `repo` scope.
- github.com, fine-grained token: [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new). On the manifests repository, allow read and write for Contents and for Pull requests.
- GitHub Enterprise Server: `https://<your-hostname>/settings/tokens`. Use the same scopes. The list of existing tokens is `https://<your-hostname>/settings/tokens`.

Put the export in the file your shell reads at startup. Ubuntu's default shell is bash, so that file is `~/.bashrc`. macOS uses zsh, so that file is `~/.zshrc`. Open a new terminal after saving, or run `source` on the file.

```bash
# ~/.bashrc on Ubuntu
export GH_TOKEN="github_pat_xxxxxxxx"

# ~/.zshrc on macOS, github.com
export GH_TOKEN="github_pat_xxxxxxxx"

# ~/.zshrc on macOS, GitHub Enterprise Server
export GH_HOST="github.example.com"
export GH_ENTERPRISE_TOKEN="github_pat_xxxxxxxx"
```

Check that `gh` sees the token:

```bash
gh auth status
```

yq 4:

```bash
# Ubuntu (amd64). Confirm the asset name for another architecture on the GitHub release.
sudo wget -O /usr/local/bin/yq \
  https://github.com/mikefarah/yq/releases/latest/download/yq_linux_amd64
sudo chmod +x /usr/local/bin/yq

# macOS
brew install yq

yq --version
```

Then install the project dependencies:

```bash
pnpm install
```

### Accounts and SSH

Git pushes with SSH, so `git@github.com` must accept your key. `gh` is separate from that SSH key: it uses `gh auth login` or `GH_TOKEN` / `GH_ENTERPRISE_TOKEN`. Both the key and the token have to belong to an account that can open pull requests on the manifests repository.

`JUMP_HOST` and `TARGET_HOST` are Host aliases in `~/.ssh/config`. `apply` runs `ssh -A <JUMP_HOST> ssh <TARGET_HOST>`, so the jump host forwards the agent and the second hop is reached from there. A plain `ssh TARGET_HOST` should open a shell on that host before you run the script.

`LOCAL_GITHUB_REPOSITORY` is your clone of the manifests repository. `REMOTE_GITHUB_REPOSITORY` is the clone on the host where `apply` runs git and kubectl. Both track the same GitHub repository. Leave `KUBECONFIG` empty when kubectl on that host uses `~/.kube/config`. Set it only when the kubeconfig lives somewhere else.

## Using the script

### Database list

`list_of_DBs.txt` has one database per line. The name has the form `dc-type-db-name`, for example `den-prod-db-orders`. Blank lines and lines that start with `#` are ignored.

For `den-prod-db-orders` the script expects these two files under `LOCAL_GITHUB_REPOSITORY`:

```text
production/kubernetes/manifests/den/den-prod-db-orders.yaml
production/kubernetes/manifests/den/den-prod-db-orders-pg-backup.yaml
```

A missing pair is recorded in `no_files_found.txt` and skipped. A valid pair is written to `pods_to_be_migrated.txt`. `apply` reads that file, so run `prepare-migration` first.

### Constants

Edit `constants.js`. Paths and host names may contain letters, numbers, dots, underscores, and hyphens. Every path is absolute.

| Constant | Meaning |
|---|---|
| `USER` | GitHub user used in the branch name: `USER/dc-type_name_backup_migration`. |
| `JUMP_HOST` | SSH config alias of the jump host. |
| `TARGET_HOST` | SSH config alias of the host where `apply` runs git and kubectl. |
| `GIT_BRANCH` | Default branch of the manifests repository (`main` or `master`). Pull requests target this branch. |
| `LOCAL_GITHUB_REPOSITORY` | Your clone of the manifests repository. `prepare-migration` reads and edits manifests here. |
| `REMOTE_GITHUB_REPOSITORY` | Clone on the host where `apply` runs git and kubectl. |
| `KUBECONFIG` | Absolute path passed to `kubectl --kubeconfig`. Empty uses `~/.kube/config` on that host. |
| `BACKUP_MOUNT_POINT` | Temporary mount where the WAL destination directory is created and owned by `postgres`. |
| `ROLLOUT_WAIT_SECONDS` | Seconds to wait after the StatefulSet apply before recreating the backup CronJob. |
| `MOVES` | The volume moves. `WAL` is compared only with `/WAL_archive` and the backup CronJob. `PG_EXTRA` is compared only with `/pg_extra`. |

A move replaces `from.path` with `to.path` and keeps the rest of the path. `/mdbs_backup1/den-prod-db-orders` with a destination of `/mdbs_backup7` becomes `/mdbs_backup7/den-prod-db-orders`. The match stops at a directory boundary, so `/mdbs_backup1` does not match `/mdbs_backup10`, and `/mdbs_shared` does not match `/mdbs_shared_one`.

An empty list leaves that volume unchanged. Several pairs in one list are how a region migrates two volumes to two destinations, or two sources to one destination. Two origins in the same list must not overlap. A database whose volume matches more than one different move is skipped.

```js
export const MOVES = {
  WAL: [
    {
      from: { server: "10.42.37.4", path: "/mdbs_backup1" },
      to:   { server: "10.42.37.9", path: "/mdbs_backup7" }
    },
    {
      from: { server: "10.42.37.4", path: "/mdbs_backup2" },
      to:   { server: "10.42.37.9", path: "/mdbs_backup8" }
    }
  ],
  PG_EXTRA: [
    {
      from: { server: "10.42.37.4", path: "/mdbs_shared_one" },
      to:   { server: "10.42.37.9", path: "/mdbs_shared_second" }
    }
  ]
};
```

For `PG_EXTRA`, `from.path` is the prefix that the manifest has today. If that prefix is the whole current path, the destination replaces it entirely. If the manifest has extra directories after the prefix, those directories are kept.

### `pnpm run prepare-migration`

For each database this command updates `GIT_BRANCH` from origin, creates the migration branch, and edits only that branch. The default branch is checked out again when the database is done. If the rewrite fails, the branch is deleted and the default branch is left as it was on origin.

The command commits only the StatefulSet manifest and the backup CronJob manifest, pushes the branch, and opens the pull request with `gh`. When the manifests already point at the destination, it prints that there is nothing to commit and removes the local branch.

At the end it writes `messages.txt` with the notification text, the pause commands, and the resume commands for the databases it inspected.

Merge the pull request before `apply` so the host in `TARGET_HOST` can check out that commit. `apply` uses the same branch name on `REMOTE_GITHUB_REPOSITORY`.

### `pnpm run apply`

This command pulls the default branch in your clone, then for each prepared database connects through `JUMP_HOST` to `TARGET_HOST`.

When the pod exists, it reads `/WAL_archive` and `/pg_extra` from inside the pod. It checks out the migration branch, mounts the WAL destination, creates the database directory as `postgres` when it is missing, and prints `kubectl diff`. It asks before applying. After a yes, it applies the StatefulSet, waits `ROLLOUT_WAIT_SECONDS`, recreates the backup CronJob, returns the remote clone to the default branch, and runs `pg_switch_wal` or `pg_switch_xlog`.

When the pod is missing, live mounts cannot be checked. The script says so and asks whether to continue. Continuing still shows the diff of the pull request and can apply the StatefulSet, which creates the pod again. Session checks and the WAL switch are skipped because there is no Postgres process to connect to.

Answer the prompts with `y` to continue. Any other answer stops that database and leaves the cluster unchanged.

### Reading the log

Green means the value already matches the destination or identifies the running pod. Red means the volume still has to move, the pod is missing or not `Running`, or the database was skipped.

| Message | Meaning |
|---|---|
| `The migration configuration is not usable` | A constant or a move is empty, relative, or overlapping. The script exits before touching git. |
| `LOCAL_GITHUB_REPOSITORY and REMOTE_GITHUB_REPOSITORY must both be set` | One of the two clone paths is blank. |
| `Skipping <name>. Expected a name like dc-type-db-name` | The line in `list_of_DBs.txt` does not have that shape. |
| `Manifests were not found` | One of the two YAML files is missing. The name is appended to `no_files_found.txt`. |
| `Preparing pull request for ... on branch ...` | The migration branch was created from the latest default branch. |
| `WAL: <current> -> <new>` | That volume will be rewritten. The same arrow is printed for `pg_extra` when its list has a match. |
| `already at the target volume` | The manifest already uses a configured destination. |
| `not part of this migration` | That list in `MOVES` is empty, so the volume is left as it is. |
| `No move matched this volume` | The current server and path are not an origin or a destination in that list. The volume is left unchanged. |
| `Manifests already point at the target volume. Nothing to commit.` | There was no diff. No pull request is opened. |
| `Opened the pull request from ...` | The branch was pushed and the pull request exists. The local default branch matches origin. |
| `Fetching the latest commits from origin.` | `apply` updated the local default branch. |
| `Pod ... is Running (... ready)` | The pod was found. The following mount lines come from `df` inside the pod. |
| `is still pending` | The live mount is not on a destination yet. |
| `Database fully migrated` | Every configured live mount is already on its destination. Continuing applies the YAML again and recreates the CronJob. |
| `Database not fully migrated` | At least one configured mount is still on its origin. |
| `Pod ... was not found` | The pod is absent. Continuing shows the diff and can apply the manifests anyway. |
| `Checking candidate path` | Directory that will be created on the WAL destination, if it does not exist yet. |
| `Mounting ... so Postgres can write the backup directory.` | The destination export is mounted on `BACKUP_MOUNT_POINT`, the directory is created or inspected, and the export is unmounted. |
| `Could not check out the migration branch` | The remote clone has no such branch. Run `prepare-migration` and make sure the push succeeded. |
| `Database name from the manifest` | Name taken from the WAL directory, the part after `dc-type-db-`. |
| `Database name: ...` | The single non-template database found inside the pod. |
| `No application database was found` | The pod only has `postgres`. Session check and WAL switch are skipped. The volume change can still be applied. |
| `More than one database matched` | The pod has several application databases. Confirm to continue with the manifest name. |
| `Database is idle and can be restarted.` | No other session is active or inside a transaction. |
| `Database is still in use and should not be restarted.` | There is an active session or an open transaction. The next prompt is still yours. |
| `Continue? [y/N]` | Nothing is applied until this answer is `y`. |
| `Aborting changes` | The answer was not `y`. The pod or StatefulSet is left as it is. |
| `StatefulSet apply failed. The backup CronJob was left unchanged.` | The CronJob was not deleted. |
| `Watch the rollout with: kubectl ...` | Command to follow the pod after the apply. The script itself does not wait for Ready. |
| `Executing pg_switch_wal()` | Postgres 10 or newer. Older servers print `Executing pg_switch_xlog()`. |
| `SSH connection reset by the server. Retry ...` | The jump connection was reset. The same remote command is tried again, up to five times. |
| `Unexpected error` | A command failed hard, usually git or yq during prepare. The process exits with status 1. |
