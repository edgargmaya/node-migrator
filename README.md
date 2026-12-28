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

`prepare-migration` authenticates `gh` with `GITHUB_ENTERPRISE_TOKEN`. Also set `GH_HOST` to the Enterprise hostname, for example `github.example.com`. Without `GH_HOST`, `gh` assumes `github.com` and does not use this token. The step-by-step token tutorial is at the end of this file.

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

Git pushes with SSH, so your key must be registered on your GitHub Enterprise account. `gh` does not use that key. It uses `GITHUB_ENTERPRISE_TOKEN`. The key and the token have to belong to an account that can open pull requests on the manifests repository.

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
| `MAX_WAIT` | Maximum seconds `apply` polls the pod after the StatefulSet apply, before recreating the backup CronJob. Set to `2100` (35 minutes). |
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

While the migration branch still exists, `apply` checks that branch out on `REMOTE_GITHUB_REPOSITORY`. After the pull request is merged, GitHub often deletes that branch. The volume change can still be pending on the cluster, because merging the manifests does not restart the pod. In that case `apply` uses `GIT_BRANCH`, which already contains the integrated manifests.

### `pnpm run apply`

This command pulls the default branch in your clone, then for each prepared database connects through `JUMP_HOST` to `TARGET_HOST`.

When the pod exists, it reads `/WAL_archive` and `/pg_extra` from inside the pod. It always tries to check out the migration branch first. If that branch does not exist, it says so and uses `GIT_BRANCH` to read the manifests, which is the path that lets a merged change still be applied after the transient branch was deleted. It then mounts the WAL destination, creates the database directory as `postgres` when it is missing, and prints `kubectl diff`. It asks before applying. After a yes, it applies the StatefulSet, polls the pod until its status is `Running` or until `MAX_WAIT` seconds have passed, recreates the backup CronJob, returns the remote clone to the default branch, and runs `pg_switch_wal` or `pg_switch_xlog`.

### Migration branch checkout

`apply` derives the branch name from the database, for example `USER/den-prod_orders_backup_migration`, and checks that branch out on the clone in `TARGET_HOST`. That is the first attempt on every database.

If git reports that the branch does not exist, the log keeps that failure visible and then continues on `GIT_BRANCH` (`main` or `master`):

```text
Tried to check out the migration branch egarciamaya/den-prod_orders_backup_migration. That branch does not exist.
Using main to check whether the manifest changes are already integrated.
```

This fallback exists because a merged pull request and a finished cluster migration are not the same event. The pull request can already be on `main`, with the transient branch deleted, while the pod is still mounted on the old NFS volume. Without the fallback, `apply` stopped on `pathspec 'branch_name' did not match any file(s) known to git` and left that database untouched.

The fallback is used only when the migration branch is absent. If the branch exists and checkout fails for another reason, `apply` still skips that database. Read `kubectl diff` after the fallback: it shows whether `GIT_BRANCH` already carries the destination volumes or still has the old ones.

When the pod is missing, live mounts cannot be checked. The script says so and asks whether to continue. Continuing still shows the diff of the pull request and can apply the StatefulSet, which creates the pod again. Session checks and the WAL switch are skipped because there is no Postgres process to connect to.

Answer the prompts with `y` to continue. Any other answer stops that database and leaves the cluster unchanged.

### Pod wait after the StatefulSet apply

After `kubectl apply` of the StatefulSet, Kubernetes recreates the database pod on the new NFS volume. `apply` no longer sleeps a fixed number of seconds. It polls `kubectl get pod` and continues as soon as the pod status is `Running`.

The first poll waits 5 seconds. Each later poll adds 10 seconds to that interval: 5, then 15, then 25, then 35, and so on. The script never waits more than `MAX_WAIT` seconds in total. If the next interval would pass `MAX_WAIT`, it waits only the seconds that remain, polls one last time, and then continues with the CronJob recreate.

`MAX_WAIT` is a whole number of seconds. `constants.js` sets it to 35 minutes, the longest rollout observed for very large databases:

```js
export const MAX_WAIT = 2100; // 35 minutes
```

A small database that is `Running` after a few seconds does not sit through those 35 minutes. The script continues at the first poll that sees `Running`. The 2100 second ceiling only matters when the rollout itself is slow.

Example with the configured `MAX_WAIT = 2100`:

1. The StatefulSet is applied and the pod starts terminating.
2. `apply` waits 5 seconds and reads the pod. Status is `Pending`. Elapsed wait: 5 seconds.
3. It waits 15 seconds and reads the pod again. Status is `Running`. Elapsed wait: 20 seconds.
4. The log prints `Pod den-prod-db-orders-0 is Running and ready to continue.`
5. The backup CronJob is recreated. The remaining time up to 2100 seconds is not used.

If the pod is still not `Running` near the ceiling, the last wait is only the seconds that remain before 2100. After that last poll the script continues even if the status is still not `Running`.

The poll looks at the `STATUS` column. It does not wait for `READY` to become `1/1`.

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
| `Could not check out the migration branch` | The branch exists, and checkout failed for another reason. That database is skipped. |
| `Tried to check out the migration branch ... That branch does not exist.` | The first checkout failed because the transient branch is gone. |
| `Using <GIT_BRANCH> to check whether the manifest changes are already integrated.` | `apply` continues on the default branch and reads the manifests from there. |
| `Database name from the manifest` | Name taken from the WAL directory, the part after `dc-type-db-`. |
| `Database name: ...` | The single non-template database found inside the pod. |
| `No application database was found` | The pod only has `postgres`. Session check and WAL switch are skipped. The volume change can still be applied. |
| `More than one database matched` | The pod has several application databases. Confirm to continue with the manifest name. |
| `Database is idle and can be restarted.` | No other session is active or inside a transaction. |
| `Database is still in use and should not be restarted.` | There is an active session or an open transaction. The next prompt is still yours. |
| `Continue? [y/N]` | Nothing is applied until this answer is `y`. |
| `Aborting changes` | The answer was not `y`. The pod or StatefulSet is left as it is. |
| `StatefulSet apply failed. The backup CronJob was left unchanged.` | The CronJob was not deleted. |
| `Watch the rollout with: kubectl ...` | Command to follow the pod after the apply. The script then polls until `Running` or until `MAX_WAIT`. |
| `Pod ... is Running and ready to continue.` | The poll saw status `Running`. CronJob recreate and the WAL switch can proceed. |
| `Executing pg_switch_wal()` | Postgres 10 or newer. Older servers print `Executing pg_switch_xlog()`. |
| `SSH connection reset by the server. Retry ...` | The jump connection was reset. The same remote command is tried again, up to five times. |
| `Unexpected error` | A command failed hard, usually git or yq during prepare. The process exits with status 1. |

## Improvements

`prepare-migration` opens each pull request with `gh pr create` and leaves it open. The operator has to merge it, and a forgotten pull request can stay alive after the cluster change. The script can still be improved so that pull request is created with automerge enabled. GitHub would then merge it when the repository rules are satisfied, and the migration branch would not remain open longer than the merge itself.

## Warnings

> **WARNING: one datacenter, one operator**
>
> Under no circumstance may two members of the team run this script in parallel against the same datacenter. `apply` mounts the WAL destination on the single path `BACKUP_MOUNT_POINT`, creates or inspects the database directory, and unmounts that path. A second run on the same compute host can mount, unmount, or rewrite that directory while the first run is still using it. The two processes collide on the volume mount. Finish one datacenter migration before another person starts the same datacenter.

> **WARNING: `MAX_WAIT` is a ceiling, not a readiness gate**
>
> When the pod status is `Running`, `apply` continues immediately. When `MAX_WAIT` seconds pass and the status is still not `Running`, `apply` still recreates the backup CronJob and still attempts `pg_switch_wal` or `pg_switch_xlog`. Read the pod status before treating that database as finished. The poll also treats `Running` as enough to continue. It does not wait for `READY` `1/1`.

> **WARNING: `MOVES` must match server and path**
>
> A volume matches a move only when both the NFS server and the path prefix match. If `constants.js` still has the server or path of another environment, the log prints `No move matched this volume`. In that case `apply` does not mount the destination and does not create the database directory, and it can still apply the migration branch. Confirm every `from` and `to` pair against the live manifests before `prepare-migration`.

> **WARNING: `kubectl diff` compares the branch with the live object**
>
> The pull request compares two git revisions. `kubectl diff` compares the migration branch with the object that is running in the cluster. That live object can differ in `image`, resources, or other fields that the pull request never touched. Applying the manifest writes the git value onto the cluster. Read the full diff before answering `y`.

> **WARNING: an existing destination directory is left as it is**
>
> If `${BACKUP_MOUNT_POINT}/<database>` already exists, `apply` prints the owner and the listing and does not run `chown`. A directory created earlier with the wrong owner stays that way. Check that listing when the log says the directory already exists.

> **WARNING: the remote clone and the mount point are shared on `TARGET_HOST`**
>
> `apply` checks out the migration branch in `REMOTE_GITHUB_REPOSITORY` and mounts NFS on `BACKUP_MOUNT_POINT`. Those two paths belong to the host, not to your laptop. A second apply, a manual `git checkout`, or a leftover mount on that host interferes with the run in progress.

> **WARNING: a missing migration branch falls back to `GIT_BRANCH`**
>
> `apply` uses `GIT_BRANCH` only after the migration branch checkout failed because that branch does not exist. If the pull request was merged, `GIT_BRANCH` has the destination volumes and the fallback can finish the cluster change. If the branch is missing because `prepare-migration` never pushed it, `GIT_BRANCH` still has the old volumes. Read `kubectl diff` before answering `y`.

> **WARNING: `apply` reads `pods_to_be_migrated.txt`**
>
> That file is written by `prepare-migration` on the machine that prepared the branches. Running `apply` from another copy of the project, or after editing `list_of_DBs.txt` without preparing again, applies a different set of databases than the one you just listed.

> **WARNING: answering `y` applies even when the database is in use**
>
> `Database is still in use and should not be restarted.` is a report. The next prompt still accepts `y`. A backup, a migration, or a long transaction at that moment is a reason to answer anything other than `y`.

## Tutorial: GitHub token for `gh`

`prepare-migration` pushes the branch with your SSH key and then runs `gh pr create`. `gh` authenticates with `GITHUB_ENTERPRISE_TOKEN`. The token must belong to an account that can open pull requests on the manifests repository. GitHub Enterprise also needs `GH_HOST`, otherwise `gh` talks to `github.com` and ignores this token.

Use one token type. A classic token and a fine-grained token both work when they have the permissions below. Fine-grained is the tighter choice because it can be limited to the manifests repository.

### Classic token

1. Log in to GitHub Enterprise in the browser.
2. Open `https://<your-enterprise-hostname>/settings/tokens`.
3. Choose **Generate new token (classic)**.
4. Give it a name that identifies this migration work, and set an expiration.
5. Enable the `repo` scope. That scope covers private repositories: reading the branch that was just pushed, and creating the pull request. `public_repo` is not enough when the manifests repository is private.
6. Generate the token and copy it immediately. GitHub shows it once.
7. If the organization uses SAML SSO, authorize the token for that organization on the same tokens page.

A classic token with `repo` can reach every repository the account can reach. Store it only in your shell startup file, and revoke it when the migration work is done.

### Fine-grained token

1. Log in to GitHub Enterprise in the browser.
2. Open `https://<your-enterprise-hostname>/settings/personal-access-tokens`.
3. Choose **Generate new token**.
4. Set the resource owner to the organization that owns the manifests repository.
5. Under repository access, choose **Only select repositories** and pick the manifests repository.
6. Set these repository permissions:
   - **Contents**: Read and write. `gh` has to see the branch that `git push` created. Write keeps the token usable if a later step needs to update that branch.
   - **Pull requests**: Read and write. `gh pr create` needs write. Read lets `gh` confirm the pull request after it exists.
   - **Metadata**: Read-only. GitHub requires this permission on fine-grained tokens.
7. Generate the token and copy it immediately. A fine-grained token starts with `github_pat_`.
8. If the organization must approve fine-grained tokens, wait until an owner approves it. Until then `gh pr create` fails even though the token string looks valid.

These permissions are enough for `prepare-migration` to open the pull request with margin. The token does not replace the SSH key: `git push` still uses the key registered on the same account.

### Export the token in the shell

Put the two exports in the file your login shell reads. Open a new terminal after saving, or `source` the file in the current one.

Ubuntu and most Linux installs use bash, so the file is `~/.bashrc`:

```bash
# ~/.bashrc
export GH_HOST="github.example.com"
export GITHUB_ENTERPRISE_TOKEN="github_pat_xxxxxxxx"
```

```bash
source ~/.bashrc
```

macOS uses zsh by default, so the file is `~/.zshrc`:

```bash
# ~/.zshrc
export GH_HOST="github.example.com"
export GITHUB_ENTERPRISE_TOKEN="github_pat_xxxxxxxx"
```

```bash
source ~/.zshrc
```

If a Linux machine uses zsh instead of bash, use `~/.zshrc` there as well. If it uses fish, put the same values in `~/.config/fish/config.fish`:

```fish
set -gx GH_HOST "github.example.com"
set -gx GITHUB_ENTERPRISE_TOKEN "github_pat_xxxxxxxx"
```

Replace `github.example.com` with the Enterprise hostname, and replace the token with the value you copied. A classic token usually starts with `ghp_`. A fine-grained token starts with `github_pat_`.

Check that `gh` sees the token and the Enterprise host:

```bash
gh auth status
```

The output must name the Enterprise host and the account that will open the pull request. If it names `github.com`, `GH_HOST` is missing from the shell that is running `gh`.
