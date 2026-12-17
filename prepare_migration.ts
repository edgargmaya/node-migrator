import {
  abortBranchScript,
  commitAndOpenPullRequestScript,
  createBranchScript,
  generateNotificationMessages,
  gitDiffScript,
  inspectDatabase,
  needsMigration,
  parseDatabaseLine,
  printCommandResult,
  printManifest,
  requireRepositoryPaths,
  rewriteVolumesScript,
  runLocalBash,
  selectDatabases,
  validateConfiguration
} from "./utils.ts";

async function main() {
  if (!validateConfiguration() || !requireRepositoryPaths()) process.exit(1);

  const lines = await selectDatabases();
  if (lines === null) process.exit(1);
  if (lines.length === 0) {
    console.log("No databases to prepare.");
    return;
  }

  const listed: { fullName: string; shortName: string }[] = [];

  for (const line of lines) {
    console.log(`\n--- ${line} ---`);
    const identity = parseDatabaseLine(line);
    if (!identity) continue;

    console.log(`Preparing pull request for ${identity.fullName} on branch ${identity.branch}`);
    const created = await runLocalBash(createBranchScript(identity.branch));
    printCommandResult(created);
    if (created.exitCode !== 0) {
      throw new Error(`Could not prepare branch ${identity.branch}. Exit code: ${created.exitCode}`);
    }

    const database = await inspectDatabase(line);
    if (!database) {
      const aborted = await runLocalBash(abortBranchScript(identity.branch));
      printCommandResult(aborted);
      continue;
    }

    printManifest(database);
    listed.push({ fullName: database.fullName, shortName: database.shortName });

    if (!needsMigration(database)) {
      console.log("Manifests already point at the target volume. Nothing to commit.");
      const aborted = await runLocalBash(abortBranchScript(database.branch));
      printCommandResult(aborted);
      continue;
    }

    const rewritten = await runLocalBash(rewriteVolumesScript(database));
    printCommandResult(rewritten);
    if (rewritten.exitCode !== 0) {
      await runLocalBash(abortBranchScript(database.branch));
      throw new Error(`Could not rewrite manifests for ${database.fullName}. Exit code: ${rewritten.exitCode}`);
    }

    const diff = await runLocalBash(gitDiffScript());
    printCommandResult(diff);

    const committed = await runLocalBash(commitAndOpenPullRequestScript(database));
    printCommandResult(committed);
    if (committed.exitCode !== 0) {
      throw new Error(`Could not finish branch ${database.branch}. Exit code: ${committed.exitCode}`);
    }
  }

  if (listed.length > 0) generateNotificationMessages(listed);
}

main().catch((error) => {
  console.error("Unexpected error:");
  console.error(error);
  process.exit(1);
});
