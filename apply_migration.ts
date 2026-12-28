import {
  applyStatefulSetScript,
  candidatePath,
  checkoutFeatureBranchScript,
  confirmWithY,
  databaseNamesScript,
  describeSessions,
  directoryLeaf,
  findPodScript,
  greenColor,
  inspectDatabase,
  isSafeDatabaseName,
  kubectlDiffScript,
  liveIsFullyMigrated,
  liveMountsScript,
  mountBackupScript,
  nonTemplateDatabaseNames,
  parseLiveMountOutput,
  parsePodTable,
  printCommandResult,
  printLiveMounts,
  printManifest,
  pullDefaultBranchScript,
  readPreparedDatabases,
  recreateCronJobScript,
  redColor,
  requireRepositoryPaths,
  rolloutWatchCommand,
  runLocalBash,
  runOnCluster,
  sessionsScript,
  switchWalScript,
  validateConfiguration,
  waitForPodRunning,
  walDestination,
  type PodRef
} from "./utils.ts";
import { GIT_BRANCH } from "./constants.js";

async function main() {
  if (!validateConfiguration() || !requireRepositoryPaths()) process.exit(1);

  const pulled = await runLocalBash(pullDefaultBranchScript());
  console.log("Fetching the latest commits from origin.");
  printCommandResult(pulled);

  const lines = await readPreparedDatabases();
  if (lines === null) process.exit(1);

  for (const line of lines) {
    console.log(`\n--- ${line} ---`);
    const database = await inspectDatabase(line);
    if (!database) continue;

    console.log("Manifest on the default branch:");
    printManifest(database);

    console.log();
    console.log("Looking up the pod in the cluster.");
    const found = await runOnCluster(findPodScript(database));
    printCommandResult(found);
    const podRow = parsePodTable(found.stdout);
    let pod: PodRef | null = null;
    let live: ReturnType<typeof parseLiveMountOutput> | null = null;
    if (found.exitCode !== 0 || !podRow) {
      console.log(redColor(`Pod ${database.statefulSetName}-0 was not found in namespace ${database.namespace}.`));
      console.log("Live WAL and pg_extra mounts cannot be checked.");
      console.log("Continuing will show the pull request diff and can apply that configuration.");
      if (!await confirmWithY()) continue;
    } else {
      pod = { ...podRow, namespace: database.namespace };
      console.log();
      const podLine = `Pod ${pod.name} is ${pod.state} (${pod.ready} ready) in namespace ${pod.namespace}.`;
      console.log(pod.state === "Running" ? greenColor(podLine) : redColor(podLine));

      const mounted = await runOnCluster(liveMountsScript(pod));
      if (mounted.stderr.trim()) console.log(mounted.stderr);
      live = parseLiveMountOutput(mounted.stdout);
      console.log();
      printLiveMounts(live);

      if (liveIsFullyMigrated(database, live)) {
        console.log(greenColor("Database fully migrated"));
        console.log("Continuing will apply the YAML again and recreate the backup CronJob.");
        if (!await confirmWithY()) continue;
      } else {
        console.log(redColor("Database not fully migrated"));
      }
    }

    const destination = walDestination(database);
    const leaf = (live?.wal ? directoryLeaf(live.wal.path) : null) ?? database.walLeaf;
    if (destination) {
      if (!leaf) {
        console.log("Could not determine the target directory name. Skipping this database.");
        continue;
      }
      console.log(`Checking candidate path ${greenColor(candidatePath(destination, leaf))}.`);
    }

    const synced = await runOnCluster(checkoutFeatureBranchScript(database.branch));
    printCommandResult(synced);
    if (synced.exitCode !== 0) {
      console.log("Could not check out the migration branch. Skipping this database.");
      continue;
    }
    if (synced.stdout.includes(`Migration branch ${database.branch} does not exist.`)) {
      console.log(`Tried to check out the migration branch ${database.branch}. That branch does not exist.`);
      console.log(`Using ${GIT_BRANCH} to check whether the manifest changes are already integrated.`);
    }

    if (destination && leaf) {
      console.log(`Mounting ${destination.server}:${destination.path} so Postgres can write the backup directory.`);
      const prepared = await runOnCluster(mountBackupScript(destination, leaf));
      printCommandResult(prepared);
      if (prepared.exitCode !== 0) {
        console.log("Could not prepare the backup directory. Skipping this database.");
        continue;
      }
    }

    const diff = await runOnCluster(kubectlDiffScript(database));
    printCommandResult(diff);

    console.log(`Database name from the manifest: ${database.databaseName}`);
    let realName: string | undefined;
    if (!pod) {
      console.log("No pod is running. Session check and WAL switch will be skipped.");
    } else {
      const listed = await runOnCluster(databaseNamesScript(pod));
      printCommandResult(listed);
      const names = listed.exitCode === 0 ? nonTemplateDatabaseNames(listed.stdout) : [];
      if (listed.exitCode !== 0) {
        console.log("Could not list databases. Session check and WAL switch will be skipped.");
      } else if (names.length > 1) {
        console.log("More than one database matched.");
        console.log(`Continuing with the manifest name: ${database.databaseName}`);
        if (!await confirmWithY()) continue;
        realName = database.databaseName;
      } else if (names.length === 1) {
        realName = names[0];
        console.log(`Database name: ${realName}`);
      } else {
        console.log("No application database was found. Session check and WAL switch will be skipped.");
      }
      if (realName && !isSafeDatabaseName(realName)) {
        console.log(`Database name ${realName} has unsupported characters. Session check and WAL switch will be skipped.`);
        realName = undefined;
      }

      if (realName) {
        const sessions = await runOnCluster(sessionsScript(pod, realName));
        printCommandResult(sessions);
        const summary = describeSessions(sessions.stdout);
        if (sessions.exitCode === 0 && summary) console.log(summary);
        else console.log("Could not read database sessions.");
      }
    }

    if (!await confirmWithY()) {
      console.log(redColor("Aborting changes"));
      const target = pod?.name ?? database.statefulSetName;
      console.log(`${pod ? "Pod" : "StatefulSet"} ${redColor(target)} will not be changed. Check the manifest before trying again.`);
      continue;
    }

    const applied = await runOnCluster(applyStatefulSetScript(database));
    printCommandResult(applied);
    if (applied.exitCode !== 0) {
      console.log("StatefulSet apply failed. The backup CronJob was left unchanged.");
      continue;
    }
    const watchPod = pod ?? {
      name: `${database.statefulSetName}-0`,
      namespace: database.namespace,
      ready: "0/1",
      state: "Pending"
    };
    console.log(`Watch the rollout with: ${rolloutWatchCommand(watchPod)}`);

    const rolledOut = await waitForPodRunning(database);
    if (rolledOut?.state === "Running") {
      console.log(greenColor(`Pod ${rolledOut.name} is Running and ready to continue.`));
    }

    const recreated = await runOnCluster(recreateCronJobScript(database));
    printCommandResult(recreated);

    if (pod && realName) {
      const switched = await runOnCluster(switchWalScript(pod, realName));
      printCommandResult(switched);
    }
  }
}

main().catch((error) => {
  console.error("Unexpected error:");
  console.error(error);
  process.exit(1);
});
