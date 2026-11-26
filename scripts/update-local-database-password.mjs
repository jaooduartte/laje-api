import { spawnSync as defaultSpawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseDotenv } from "dotenv";

const projectDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const awsCredentialVariables = [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_SECURITY_TOKEN",
];

function configuredValue(processEnvironment, fileEnvironment, name) {
  const value = processEnvironment[name] || fileEnvironment[name];
  return typeof value === "string" ? value.trim() : "";
}

function execute(spawnSync, executable, argumentsList, options) {
  const result = spawnSync(executable, argumentsList, {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    stdio: options.interactive ? "inherit" : ["ignore", "pipe", "pipe"],
  });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      result.stderr?.trim() || result.stdout?.trim() || `${executable} encerrou com erro.`,
    );
  }

  return `${result.stdout ?? ""}`.trim() || `${result.stderr ?? ""}`.trim();
}

function awsArguments(argumentsList, region, profile) {
  const globalArguments = ["--no-cli-pager"];
  if (region) globalArguments.push("--region", region);
  if (profile) globalArguments.push("--profile", profile);
  return [...argumentsList, ...globalArguments];
}

function parseAwsJson(output, operation) {
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`AWS CLI retornou uma resposta inválida em ${operation}.`, { cause: error });
  }
}

function isAuthenticationError(message) {
  return /expired|unable to locate credentials|could not find credentials|no valid credential|invalidclienttoken|unrecognizedclient|security token.*invalid/i.test(
    message,
  );
}

function supportsAwsLogin(versionOutput) {
  const match = versionOutput.match(/aws-cli\/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return false;
  const [, majorText, minorText, patchText] = match;
  const major = Number(majorText);
  const minor = Number(minorText);
  const patch = Number(patchText);
  return major > 2 || (major === 2 && (minor > 32 || (minor === 32 && patch >= 0)));
}

function removeStaticCredentials(environment) {
  const cleanEnvironment = { ...environment };
  for (const variable of awsCredentialVariables) delete cleanEnvironment[variable];
  return cleanEnvironment;
}

function ensureEnvIsGitIgnored(spawnSync, workingDirectory) {
  try {
    const result = spawnSync("git", ["check-ignore", "--quiet", ".env"], {
      cwd: workingDirectory,
      stdio: "ignore",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error("not ignored");
  } catch (error) {
    throw new Error("O arquivo .env não está ignorado pelo Git; nenhuma credencial foi gravada.", {
      cause: error,
    });
  }
}

function encodeDotenvPassword(password) {
  if (password.includes("'") || /[\r\n]/.test(password)) {
    throw new Error("A senha retornada não pode ser representada com segurança no arquivo .env.");
  }
  return `'${password}'`;
}

function replaceDatabasePassword(contents, password) {
  const assignments = [...contents.matchAll(/^[\t ]*(?:export[\t ]+)?DATABASE_PASSWORD[\t ]*=/gm)];
  if (assignments.length > 1) {
    throw new Error("O .env contém mais de uma definição de DATABASE_PASSWORD.");
  }

  const assignment = /^([\t ]*(?:export[\t ]+)?DATABASE_PASSWORD[\t ]*=[\t ]*)[^\r\n]*(\r?)$/m;
  const encodedPassword = encodeDotenvPassword(password);
  if (assignments.length === 1) {
    return contents.replace(
      assignment,
      (_match, prefix, carriageReturn) => `${prefix}${encodedPassword}${carriageReturn}`,
    );
  }

  const lineEnding = contents.includes("\r\n") ? "\r\n" : "\n";
  const separator = contents.length === 0 || contents.endsWith("\n") ? "" : lineEnding;
  return `${contents}${separator}DATABASE_PASSWORD=${encodedPassword}${lineEnding}`;
}

function assertConfiguredDatabaseUrlIsEmpty(processEnvironment, fileEnvironment) {
  if (configuredValue(processEnvironment, fileEnvironment, "DATABASE_URL")) {
    throw new Error(
      "DATABASE_URL está definida e tem precedência sobre DATABASE_PASSWORD; limpe essa variável antes de atualizar .env.",
    );
  }

  if (processEnvironment.DATABASE_PASSWORD?.trim()) {
    throw new Error(
      "DATABASE_PASSWORD está definida no ambiente do terminal e sobreporia o valor de .env.",
    );
  }
}

function loadLocalEnvironment(workingDirectory) {
  const environmentFilePath = path.join(workingDirectory, ".env");
  let contents;

  try {
    contents = readFileSync(environmentFilePath, "utf8");
  } catch (error) {
    throw new Error("Não foi possível ler o .env local do laje-api.", { cause: error });
  }

  return {
    environmentFilePath,
    contents,
    values: parseDotenv(contents),
  };
}

function validateExpectedAccount(identity, expectedAccountId) {
  if (identity.Account !== expectedAccountId) {
    throw new Error(
      "A identidade AWS ativa não corresponde a AWS_EXPECTED_ACCOUNT_ID do .env. Nenhuma credencial foi gravada.",
    );
  }
}

function getAwsIdentity({ spawnSync, environment, workingDirectory, region, profile }) {
  const output = execute(
    spawnSync,
    "aws",
    awsArguments(["sts", "get-caller-identity", "--output", "json"], region, profile),
    { cwd: workingDirectory, env: environment },
  );
  return parseAwsJson(output, "sts get-caller-identity");
}

function authenticateAws({ spawnSync, environment, workingDirectory, region, profile }) {
  let awsEnvironment = environment;
  let identity;

  try {
    identity = getAwsIdentity({
      spawnSync,
      environment: awsEnvironment,
      workingDirectory,
      region,
      profile,
    });
  } catch (error) {
    if (!isAuthenticationError(error.message)) {
      throw new Error(`Não foi possível validar a sessão AWS: ${error.message}`, { cause: error });
    }

    const versionOutput = execute(spawnSync, "aws", ["--version"], {
      cwd: workingDirectory,
      env: awsEnvironment,
    });
    if (!supportsAwsLogin(versionOutput)) {
      throw new Error("O comando aws login exige AWS CLI 2.32.0 ou mais recente.", {
        cause: error,
      });
    }

    awsEnvironment = removeStaticCredentials(awsEnvironment);
    const loginArguments = ["login"];
    if (profile) loginArguments.push("--profile", profile);
    if (region) loginArguments.push("--region", region);
    execute(spawnSync, "aws", loginArguments, {
      cwd: workingDirectory,
      env: awsEnvironment,
      interactive: true,
    });

    identity = getAwsIdentity({
      spawnSync,
      environment: awsEnvironment,
      workingDirectory,
      region,
      profile,
    });
  }

  return { identity, environment: awsEnvironment };
}

export function updateLocalDatabasePassword({
  workingDirectory = projectDirectory,
  environment = process.env,
  spawnSync = defaultSpawnSync,
  log = console.log,
  showPassword = false,
} = {}) {
  const localEnvironment = loadLocalEnvironment(workingDirectory);
  const fileEnvironment = localEnvironment.values;
  assertConfiguredDatabaseUrlIsEmpty(environment, fileEnvironment);
  ensureEnvIsGitIgnored(spawnSync, workingDirectory);

  const expectedAccountId = configuredValue(
    environment,
    fileEnvironment,
    "AWS_EXPECTED_ACCOUNT_ID",
  );
  const region = configuredValue(environment, fileEnvironment, "AWS_REGION") || "sa-east-1";
  const instanceIdentifier = configuredValue(
    environment,
    fileEnvironment,
    "AWS_RDS_INSTANCE_IDENTIFIER",
  );
  const databaseUser = configuredValue(environment, fileEnvironment, "DATABASE_USER");
  const profile = configuredValue(environment, fileEnvironment, "AWS_PROFILE");

  if (!/^\d{12}$/.test(expectedAccountId)) {
    throw new Error("AWS_EXPECTED_ACCOUNT_ID precisa conter o ID da conta esperada no .env.");
  }
  if (!instanceIdentifier || !databaseUser) {
    throw new Error(
      "AWS_RDS_INSTANCE_IDENTIFIER e DATABASE_USER precisam estar definidos no .env.",
    );
  }

  const authentication = authenticateAws({
    spawnSync,
    environment,
    workingDirectory,
    region,
    profile,
  });
  validateExpectedAccount(authentication.identity, expectedAccountId);

  const rdsDescription = parseAwsJson(
    execute(
      spawnSync,
      "aws",
      awsArguments(
        [
          "rds",
          "describe-db-instances",
          "--db-instance-identifier",
          instanceIdentifier,
          "--query",
          "DBInstances[0].{identifier:DBInstanceIdentifier,status:DBInstanceStatus,username:MasterUsername,secretArn:MasterUserSecret.SecretArn}",
          "--output",
          "json",
        ],
        region,
        profile,
      ),
      { cwd: workingDirectory, env: authentication.environment },
    ),
    "rds describe-db-instances",
  );

  if (rdsDescription?.identifier !== instanceIdentifier || !rdsDescription.secretArn) {
    throw new Error("A instância RDS não retornou um secret mestre gerenciado pelo RDS.");
  }
  if (rdsDescription.username !== databaseUser) {
    throw new Error("DATABASE_USER não corresponde ao usuário mestre configurado no RDS.");
  }

  const secretString = execute(
    spawnSync,
    "aws",
    awsArguments(
      [
        "secretsmanager",
        "get-secret-value",
        "--secret-id",
        rdsDescription.secretArn,
        "--version-stage",
        "AWSCURRENT",
        "--query",
        "SecretString",
        "--output",
        "text",
      ],
      region,
      profile,
    ),
    { cwd: workingDirectory, env: authentication.environment },
  );
  const secret = parseAwsJson(secretString, "secretsmanager get-secret-value");

  if (secret.username !== databaseUser || typeof secret.password !== "string" || !secret.password) {
    throw new Error("O secret AWSCURRENT não corresponde ao usuário configurado no .env.");
  }

  const updatedContents = replaceDatabasePassword(localEnvironment.contents, secret.password);
  writeFileSync(localEnvironment.environmentFilePath, updatedContents);

  if (showPassword) {
    log(`DATABASE_PASSWORD atualizado em .env: ${secret.password}`);
  } else {
    log("DATABASE_PASSWORD atualizado em .env. O valor da senha ficou oculto.");
  }
}

function isDirectExecution() {
  return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isDirectExecution()) {
  const options = process.argv.slice(2);
  if (
    options.some((option) => option !== "--show") ||
    options.filter((option) => option === "--show").length > 1
  ) {
    console.error("Uso: npm run password [-- --show]");
    process.exitCode = 1;
  } else {
    try {
      updateLocalDatabasePassword({ showPassword: options.includes("--show") });
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
