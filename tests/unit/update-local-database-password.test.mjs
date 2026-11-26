import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse as parseDotenv } from "dotenv";

import { updateLocalDatabasePassword } from "../../scripts/update-local-database-password.mjs";

const currentPassword = "new#secret$&back\\slash`mark";

function createProjectDirectory() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "laje-api-password-"));
  const environmentPath = path.join(directory, ".env");
  const contents = [
    "AWS_REGION=sa-east-1",
    "AWS_EXPECTED_ACCOUNT_ID=123456789012",
    "AWS_RDS_INSTANCE_IDENTIFIER=laje-staging-postgres",
    "DATABASE_USER=laje_admin",
    "DATABASE_PASSWORD=old-password",
    "DATABASE_URL=",
    "",
  ].join("\n");
  writeFileSync(environmentPath, contents);
  return { directory, environmentPath, contents };
}

function createAwsRunner({
  accountId = "123456789012",
  secretUsername = "laje_admin",
  expiredSession = false,
  cliVersion = "aws-cli/2.32.0 Python/3.11",
} = {}) {
  const calls = [];
  let identityCalls = 0;
  const spawnSync = (executable, argumentsList, options) => {
    calls.push({ executable, argumentsList, options });
    if (executable === "git") return { status: 0, stdout: "", stderr: "" };
    if (argumentsList[0] === "--version") {
      return { status: 0, stdout: "", stderr: cliVersion };
    }
    if (argumentsList[0] === "login") {
      return { status: 0, stdout: "", stderr: "" };
    }
    if (argumentsList[0] === "sts") {
      identityCalls += 1;
      if (expiredSession && identityCalls === 1) {
        return {
          status: 1,
          stdout: "",
          stderr: "Your session has expired. Please reauthenticate using 'aws login'.",
        };
      }
      return {
        status: 0,
        stdout: JSON.stringify({ Account: accountId, Arn: "arn:aws:iam::123456789012:user/test" }),
        stderr: "",
      };
    }
    if (argumentsList[0] === "rds") {
      return {
        status: 0,
        stdout: JSON.stringify({
          identifier: "laje-staging-postgres",
          status: "available",
          username: "laje_admin",
          secretArn: "arn:aws:secretsmanager:sa-east-1:123456789012:secret:rds!db-test",
        }),
        stderr: "",
      };
    }
    if (argumentsList[0] === "secretsmanager") {
      return {
        status: 0,
        stdout: JSON.stringify({ username: secretUsername, password: currentPassword }),
        stderr: "",
      };
    }
    throw new Error(`Unexpected command: ${argumentsList.join(" ")}`);
  };

  return { calls, spawnSync };
}

test("updates only DATABASE_PASSWORD from AWSCURRENT and keeps its value out of output", () => {
  const project = createProjectDirectory();
  const { calls, spawnSync } = createAwsRunner();
  const messages = [];

  try {
    updateLocalDatabasePassword({
      workingDirectory: project.directory,
      environment: {},
      spawnSync,
      log: (message) => messages.push(message),
    });

    const updatedEnvironment = parseDotenv(readFileSync(project.environmentPath, "utf8"));
    assert.equal(updatedEnvironment.DATABASE_PASSWORD, currentPassword);
    assert.equal(updatedEnvironment.DATABASE_USER, "laje_admin");
    assert.equal(updatedEnvironment.AWS_RDS_INSTANCE_IDENTIFIER, "laje-staging-postgres");
    assert.equal(messages.join(" ").includes(currentPassword), false);
    assert.equal(
      calls
        .filter((call) => call.executable === "aws")
        .some((call) => call.argumentsList[0] === "login"),
      false,
    );
  } finally {
    rmSync(project.directory, { recursive: true, force: true });
  }
});

test("logs in only after an expired session and verifies the account again", () => {
  const project = createProjectDirectory();
  const { calls, spawnSync } = createAwsRunner({ expiredSession: true });

  try {
    updateLocalDatabasePassword({
      workingDirectory: project.directory,
      environment: { AWS_PROFILE: "staging", AWS_ACCESS_KEY_ID: "expired-key" },
      spawnSync,
      log: () => {},
    });

    const loginCall = calls.find((call) => call.argumentsList[0] === "login");
    assert.deepEqual(loginCall.argumentsList, [
      "login",
      "--profile",
      "staging",
      "--region",
      "sa-east-1",
    ]);
    assert.equal(loginCall.options.env.AWS_ACCESS_KEY_ID, undefined);
    assert.equal(calls.filter((call) => call.argumentsList[0] === "sts").length, 2);
    assert.equal(
      calls
        .find((call) => call.argumentsList[0] === "secretsmanager")
        .argumentsList.includes("AWSCURRENT"),
      true,
    );
  } finally {
    rmSync(project.directory, { recursive: true, force: true });
  }
});

test("does not retrieve or write a secret when the active account is unexpected", () => {
  const project = createProjectDirectory();
  const { calls, spawnSync } = createAwsRunner({ accountId: "999999999999" });

  try {
    assert.throws(
      () =>
        updateLocalDatabasePassword({
          workingDirectory: project.directory,
          environment: {},
          spawnSync,
          log: () => {},
        }),
      /não corresponde a AWS_EXPECTED_ACCOUNT_ID/,
    );
    assert.equal(readFileSync(project.environmentPath, "utf8"), project.contents);
    assert.equal(
      calls.some((call) => call.argumentsList[0] === "secretsmanager"),
      false,
    );
  } finally {
    rmSync(project.directory, { recursive: true, force: true });
  }
});

test("refuses a secret for a different database user without updating .env", () => {
  const project = createProjectDirectory();
  const { spawnSync } = createAwsRunner({ secretUsername: "different_user" });

  try {
    assert.throws(
      () =>
        updateLocalDatabasePassword({
          workingDirectory: project.directory,
          environment: {},
          spawnSync,
          log: () => {},
        }),
      /não corresponde ao usuário configurado/,
    );
    assert.equal(readFileSync(project.environmentPath, "utf8"), project.contents);
  } finally {
    rmSync(project.directory, { recursive: true, force: true });
  }
});

test("refuses to write when DATABASE_URL overrides DATABASE_PASSWORD", () => {
  const project = createProjectDirectory();
  const { calls, spawnSync } = createAwsRunner();

  try {
    assert.throws(
      () =>
        updateLocalDatabasePassword({
          workingDirectory: project.directory,
          environment: { DATABASE_URL: "postgresql://configured-in-shell" },
          spawnSync,
          log: () => {},
        }),
      /DATABASE_URL está definida/,
    );
    assert.equal(readFileSync(project.environmentPath, "utf8"), project.contents);
    assert.equal(
      calls.some((call) => call.argumentsList[0] === "sts"),
      false,
    );
  } finally {
    rmSync(project.directory, { recursive: true, force: true });
  }
});

test("refuses to write the password if .env is not ignored by Git", () => {
  const project = createProjectDirectory();
  const { calls, spawnSync: awsRunner } = createAwsRunner();
  const spawnSync = (executable, argumentsList, options) => {
    if (executable === "git") return { status: 1, stdout: "", stderr: "" };
    return awsRunner(executable, argumentsList, options);
  };

  try {
    assert.throws(
      () =>
        updateLocalDatabasePassword({
          workingDirectory: project.directory,
          environment: {},
          spawnSync,
          log: () => {},
        }),
      /\.env não está ignorado pelo Git/,
    );
    assert.equal(readFileSync(project.environmentPath, "utf8"), project.contents);
    assert.equal(
      calls.some((call) => call.argumentsList[0] === "sts"),
      false,
    );
  } finally {
    rmSync(project.directory, { recursive: true, force: true });
  }
});

test("does not run aws login when the CLI is too old", () => {
  const project = createProjectDirectory();
  const { calls, spawnSync } = createAwsRunner({
    expiredSession: true,
    cliVersion: "aws-cli/2.31.0 Python/3.11",
  });

  try {
    assert.throws(
      () =>
        updateLocalDatabasePassword({
          workingDirectory: project.directory,
          environment: {},
          spawnSync,
          log: () => {},
        }),
      /AWS CLI 2\.32\.0 ou mais recente/,
    );
    assert.equal(
      calls.some((call) => call.argumentsList[0] === "login"),
      false,
    );
    assert.equal(readFileSync(project.environmentPath, "utf8"), project.contents);
  } finally {
    rmSync(project.directory, { recursive: true, force: true });
  }
});

test("prints the password only when explicitly requested", () => {
  const project = createProjectDirectory();
  const { spawnSync } = createAwsRunner();
  const messages = [];

  try {
    updateLocalDatabasePassword({
      workingDirectory: project.directory,
      environment: {},
      spawnSync,
      log: (message) => messages.push(message),
      showPassword: true,
    });

    assert.equal(messages[0].includes(currentPassword), true);
  } finally {
    rmSync(project.directory, { recursive: true, force: true });
  }
});
