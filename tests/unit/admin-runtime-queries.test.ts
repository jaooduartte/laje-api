import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import type { AuthService } from "../../src/modules/auth/auth.service.js";
import type { DatabaseQueryExecutor } from "../../src/database/types.js";

process.env.NODE_ENV = "test";
process.env.PORT = "3000";
process.env.DATABASE_URL = "postgresql://laje:laje@localhost:5432/laje";
process.env.CORS_ORIGINS = "http://localhost:8080";
process.env.AUTH_ENABLED = "false";
process.env.AWS_ENABLED = "false";
process.env.MAIL_ENABLED = "false";

const [
  { database },
  { errorHandler },
  { createAdminRuntimeRouter },
  { createLeagueEventConflictsRouter },
] = await Promise.all([
  import("../../src/database/index.js"),
  import("../../src/common/middlewares/error-handler.middleware.js"),
  import("../../src/modules/admin-runtime/admin-runtime.routes.js"),
  import("../../src/modules/league-events/league-event-conflicts.routes.js"),
]);

const ID = "b37e22a1-8181-43b2-98a1-29db7e864f0a";
function createAuth(permissionLevel: "VIEW" | "EDIT" = "EDIT"): AuthService {
  return {
    authenticateAccessToken: async () => ({
      userId: ID,
      sessionId: ID,
      user: {
        id: ID,
        name: "Admin",
        email: null,
        role: "admin",
        profile: null,
        canAccessAdminPanel: true,
        permissions: ["users", "logs"].map((scope) => ({ scope, level: permissionLevel })),
      },
    }),
  } as unknown as AuthService;
}

const auth = createAuth();

test("LAJE-38 admin audit and conflict endpoints use parameterized read-only queries", async (t) => {
  const sql: string[] = [];
  t.mock.method(database, "query", async (statement: string) => {
    sql.push(statement);
    if (statement.includes("FROM public.admin_action_logs\n         WHERE")) {
      return { rows: [{ id: ID, totalCount: 1, actionType: "LOGIN" }], count: 1 };
    }
    return { rows: [], count: 0 };
  });
  const app = express();
  app.use("/admin-runtime", createAdminRuntimeRouter(auth));
  app.use("/league-events", createLeagueEventConflictsRouter());
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;

  const users = await fetch(url + "/admin-runtime/users", {
    headers: { authorization: "Bearer synthetic" },
  });
  assert.equal(users.status, 200);
  const userBody = (await users.json()) as { data: { users: unknown[]; profiles: unknown[] } };
  assert.deepEqual(userBody.data, { users: [], profiles: [] });

  const logs = await fetch(url + `/admin-runtime/logs?userId=${ID}&actionType=LOGIN&search=login`, {
    headers: { authorization: "Bearer synthetic" },
  });
  assert.equal(logs.status, 200);
  const logBody = (await logs.json()) as { data: { totalCount: number; logs: unknown[] } };
  assert.equal(logBody.data.totalCount, 1);
  assert.equal(logBody.data.logs.length, 1);
  assert.ok(
    sql.some((statement) => statement.includes("action_type = $2::public.admin_action_type")),
  );

  const conflict = await fetch(
    url + "/league-events/reservation-requests/conflicts?date=2026-10-30",
  );
  assert.equal(conflict.status, 200);
  assert.deepEqual(((await conflict.json()) as { data: unknown[] }).data, []);
  const invalid = await fetch(url + "/league-events/reservation-requests/conflicts");
  assert.equal(invalid.status, 422);
});

test("creates pending administrative users through the dedicated API with permission and audit", async (t) => {
  const statements: string[] = [];
  const parametersByStatement = new Map<string, readonly unknown[] | undefined>();
  let existingUser = false;
  const executor: DatabaseQueryExecutor = {
    async query<Row extends Record<string, unknown>>(
      statement: string,
      parameters?: readonly unknown[],
    ) {
      statements.push(statement);
      parametersByStatement.set(statement, parameters);
      let rows: Record<string, unknown>[] = [];
      if (statement.includes("FROM public.admin_profiles")) {
        rows = [{ name: "Admin", systemRole: "admin" }];
      } else if (statement.includes("SELECT 1")) {
        rows = existingUser ? [{ exists: true }] : [];
      } else if (statement.includes("INSERT INTO public.admin_user_profiles")) {
        existingUser = true;
        rows = [{ userId: ID }];
      }
      return { rows: rows as unknown as Row[], count: rows.length };
    },
  };
  t.mock.method(
    database,
    "transaction",
    async <Result>(work: (executor: DatabaseQueryExecutor) => Promise<Result>) => work(executor),
  );

  const app = express();
  app.use(express.json());
  app.use("/admin-runtime", createAdminRuntimeRouter(auth));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const response = await fetch(`http://127.0.0.1:${address.port}/admin-runtime/users`, {
    method: "POST",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      name: "Avaliador TCC",
      loginIdentifier: "TCC-Tester",
      profileId: ID,
    }),
  });

  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { data: { userId: ID } });
  assert.ok(
    statements.some((statement) =>
      statement.includes("'PENDING'::public.admin_user_password_status"),
    ),
  );
  const userInsertStatement = statements.find((statement) =>
    statement.includes("INSERT INTO public.admin_user_profiles"),
  );
  assert.ok(userInsertStatement);
  assert.deepEqual(parametersByStatement.get(userInsertStatement), [
    ID,
    "Avaliador TCC",
    "tcc-tester",
  ]);
  assert.ok(statements.some((statement) => statement.includes("INSERT INTO public.user_roles")));
  const auditStatement = statements.find((statement) =>
    statement.includes("INSERT INTO public.admin_action_logs"),
  );
  assert.ok(auditStatement);
  const auditParameters = parametersByStatement.get(auditStatement);
  assert.equal(
    auditParameters?.[5] &&
      JSON.stringify(auditParameters[5]).includes('"password_status":"PENDING"'),
    true,
  );
  assert.equal(
    auditParameters?.[6] && JSON.stringify(auditParameters[6]).includes('"source":"laje-api"'),
    true,
  );

  const duplicateResponse = await fetch(`http://127.0.0.1:${address.port}/admin-runtime/users`, {
    method: "POST",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ name: "Outro Avaliador", loginIdentifier: "tcc-tester", profileId: ID }),
  });

  assert.equal(duplicateResponse.status, 409);
  assert.equal(
    statements.filter((statement) => statement.includes("INSERT INTO public.admin_user_profiles"))
      .length,
    1,
  );
});

test("updates an administrative user's name through the dedicated API with audit", async (t) => {
  const statements: string[] = [];
  const parametersByStatement = new Map<string, readonly unknown[] | undefined>();
  const executor: DatabaseQueryExecutor = {
    async query<Row extends Record<string, unknown>>(
      statement: string,
      parameters?: readonly unknown[],
    ) {
      statements.push(statement);
      parametersByStatement.set(statement, parameters);
      const rows = statement.includes("FOR UPDATE OF aup")
        ? [
            {
              name: "Nome anterior",
              loginIdentifier: "avaliador",
              email: null,
              profileId: ID,
              profileName: "Avaliadores",
              passwordStatus: "PENDING",
            },
          ]
        : [];
      return { rows: rows as unknown as Row[], count: rows.length };
    },
  };
  t.mock.method(
    database,
    "transaction",
    async <Result>(work: (executor: DatabaseQueryExecutor) => Promise<Result>) => work(executor),
  );

  const app = express();
  app.use(express.json());
  app.use("/admin-runtime", createAdminRuntimeRouter(auth));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const response = await fetch(`http://127.0.0.1:${address.port}/admin-runtime/users/${ID}`, {
    method: "PATCH",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ name: "Nome atualizado" }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: { updated: true } });
  const updateStatement = statements.find((statement) =>
    statement.includes("UPDATE public.admin_user_profiles"),
  );
  assert.ok(updateStatement);
  assert.deepEqual(parametersByStatement.get(updateStatement), [ID, "Nome atualizado", ID]);
  const auditStatement = statements.find((statement) =>
    statement.includes("'UPDATE'::public.admin_action_type"),
  );
  assert.ok(auditStatement);
  assert.ok(
    statements.findIndex((statement) => statement.includes("UPDATE public.admin_user_profiles")) <
      statements.findIndex((statement) => statement.includes("'UPDATE'::public.admin_action_type")),
  );
  assert.equal(
    JSON.stringify(parametersByStatement.get(auditStatement)?.[6]).includes(
      '"name":"Nome atualizado"',
    ),
    true,
  );
});

test("updates an administrative user's access profile and password atomically through the dedicated API", async (t) => {
  const targetUserId = "91f6bc5e-e32f-4dd0-99ed-43111c020a1c";
  const nextProfileId = "3b2bf5c0-e623-4d13-b0a8-dc31bfc5a6a0";
  const statements: string[] = [];
  const parametersByStatement = new Map<string, readonly unknown[] | undefined>();
  const executor: DatabaseQueryExecutor = {
    async query<Row extends Record<string, unknown>>(
      statement: string,
      parameters?: readonly unknown[],
    ) {
      statements.push(statement);
      parametersByStatement.set(statement, parameters);
      let rows: Record<string, unknown>[] = [];
      if (statement.includes("FOR UPDATE OF aup")) {
        rows = [
          {
            name: "Nome anterior",
            loginIdentifier: "avaliador",
            email: null,
            profileId: ID,
            profileName: "Avaliadores",
            passwordStatus: "PENDING",
          },
        ];
      } else if (statement.includes("FROM public.admin_profiles")) {
        rows = [{ name: "Operações", systemRole: "eventos" }];
      }
      return { rows: rows as unknown as Row[], count: rows.length };
    },
  };
  t.mock.method(
    database,
    "transaction",
    async <Result>(work: (executor: DatabaseQueryExecutor) => Promise<Result>) => work(executor),
  );

  const app = express();
  app.use(express.json());
  app.use("/admin-runtime", createAdminRuntimeRouter(auth));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const response = await fetch(
    `http://127.0.0.1:${address.port}/admin-runtime/users/${targetUserId}`,
    {
      method: "PATCH",
      headers: {
        authorization: "Bearer synthetic",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "Nome atualizado",
        profileId: nextProfileId,
        newPassword: "senha-segura-123",
      }),
    },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: { updated: true } });
  const profileUpdateStatement = statements.find(
    (statement) =>
      statement.includes("UPDATE public.admin_user_profiles") && statement.includes("profile_id ="),
  );
  assert.ok(profileUpdateStatement);
  assert.deepEqual(parametersByStatement.get(profileUpdateStatement), [
    targetUserId,
    "Nome atualizado",
    nextProfileId,
  ]);
  assert.ok(statements.some((statement) => statement.includes("DELETE FROM public.user_roles")));
  const roleInsertStatement = statements.find((statement) =>
    statement.includes("INSERT INTO public.user_roles"),
  );
  assert.ok(roleInsertStatement);
  assert.deepEqual(parametersByStatement.get(roleInsertStatement), [targetUserId, "eventos"]);
  const passwordUpsertStatement = statements.find((statement) =>
    statement.includes("INSERT INTO public.admin_auth_accounts"),
  );
  assert.ok(passwordUpsertStatement);
  const passwordParameters = parametersByStatement.get(passwordUpsertStatement);
  assert.equal(passwordParameters?.[0], targetUserId);
  assert.match(String(passwordParameters?.[1]), /^scrypt\$16384\$8\$1\$/);
  assert.ok(
    statements.some(
      (statement) =>
        statement.includes("UPDATE public.admin_auth_sessions") &&
        statement.includes("id <> $2::uuid"),
    ),
  );
  assert.ok(
    statements.some((statement) => statement.includes("'UPDATE'::public.admin_action_type")),
  );
  assert.ok(
    statements.some((statement) =>
      statement.includes("'PASSWORD_CHANGED'::public.admin_action_type"),
    ),
  );
  assert.equal(
    JSON.stringify([...parametersByStatement.values()]).includes("senha-segura-123"),
    false,
  );
});

test("resets selected administrative passwords, revokes sessions, and skips the authenticated user", async (t) => {
  const targetUserId = "91f6bc5e-e32f-4dd0-99ed-43111c020a1c";
  const statements: string[] = [];
  const parametersByStatement = new Map<string, readonly unknown[] | undefined>();
  const executor: DatabaseQueryExecutor = {
    async query<Row extends Record<string, unknown>>(
      statement: string,
      parameters?: readonly unknown[],
    ) {
      statements.push(statement);
      parametersByStatement.set(statement, parameters);
      const rows = statement.includes("FOR UPDATE OF aup")
        ? [
            {
              userId: targetUserId,
              name: "Usuário pendente",
              loginIdentifier: "avaliador",
              email: null,
              passwordStatus: "ACTIVE",
            },
          ]
        : [];
      return { rows: rows as unknown as Row[], count: rows.length };
    },
  };
  t.mock.method(
    database,
    "transaction",
    async <Result>(work: (executor: DatabaseQueryExecutor) => Promise<Result>) => work(executor),
  );

  const app = express();
  app.use(express.json());
  app.use("/admin-runtime", createAdminRuntimeRouter(auth));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const response = await fetch(
    `http://127.0.0.1:${address.port}/admin-runtime/users/password-setup/reset`,
    {
      method: "POST",
      headers: {
        authorization: "Bearer synthetic",
        "content-type": "application/json",
      },
      body: JSON.stringify({ targetUserIds: [targetUserId, ID, targetUserId] }),
    },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: { resetCount: 1 } });
  const usersSelect = statements.find((statement) => statement.includes("FOR UPDATE OF aup"));
  assert.ok(usersSelect);
  assert.match(usersSelect, /aup\.user_id <> \$2::uuid/);
  assert.deepEqual(parametersByStatement.get(usersSelect), [[targetUserId, ID], ID]);
  assert.ok(
    statements.some((statement) =>
      statement.includes("password_status = 'PENDING'::public.admin_user_password_status"),
    ),
  );
  assert.ok(
    statements.some((statement) =>
      statement.includes("SET password_hash = NULL, password_changed_at = NULL"),
    ),
  );
  assert.ok(
    statements.some(
      (statement) =>
        statement.includes("UPDATE public.admin_auth_sessions") &&
        statement.includes("revoked_at = now()"),
    ),
  );
  assert.ok(
    statements.some((statement) =>
      statement.includes("'PASSWORD_CHANGED'::public.admin_action_type"),
    ),
  );
});

test("deletes selected administrative users, skips the authenticated user, and records audit", async (t) => {
  const targetUserId = "91f6bc5e-e32f-4dd0-99ed-43111c020a1c";
  const statements: string[] = [];
  const parametersByStatement = new Map<string, readonly unknown[] | undefined>();
  const executor: DatabaseQueryExecutor = {
    async query<Row extends Record<string, unknown>>(
      statement: string,
      parameters?: readonly unknown[],
    ) {
      statements.push(statement);
      parametersByStatement.set(statement, parameters);
      const rows = statement.includes("FOR UPDATE OF aup")
        ? [
            {
              userId: targetUserId,
              name: "Usuário removido",
              loginIdentifier: "removido",
              email: "removido@example.com",
              profileName: "Avaliadores",
              passwordStatus: "PENDING",
            },
          ]
        : [];
      return { rows: rows as unknown as Row[], count: rows.length };
    },
  };
  t.mock.method(
    database,
    "transaction",
    async <Result>(work: (executor: DatabaseQueryExecutor) => Promise<Result>) => work(executor),
  );

  const app = express();
  app.use(express.json());
  app.use("/admin-runtime", createAdminRuntimeRouter(auth));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const response = await fetch(`http://127.0.0.1:${address.port}/admin-runtime/users`, {
    method: "DELETE",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ targetUserIds: [targetUserId, ID, targetUserId] }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: { deletedCount: 1 } });
  const usersSelect = statements.find((statement) => statement.includes("FOR UPDATE OF aup"));
  assert.ok(usersSelect);
  assert.match(usersSelect, /aup\.user_id <> \$2::uuid/);
  assert.deepEqual(parametersByStatement.get(usersSelect), [[targetUserId, ID], ID]);
  const auditStatement = statements.find((statement) =>
    statement.includes("'DELETE'::public.admin_action_type"),
  );
  assert.ok(auditStatement);
  assert.ok(
    statements.findIndex((statement) => statement.includes("'DELETE'::public.admin_action_type")) <
      statements.findIndex((statement) => statement.includes("DELETE FROM public.user_roles")),
  );
  assert.ok(
    statements.some((statement) =>
      statement.includes("DELETE FROM public.admin_user_profiles WHERE user_id = $1::uuid"),
    ),
  );
  assert.equal(
    parametersByStatement.get(auditStatement)?.[5] &&
      JSON.stringify(parametersByStatement.get(auditStatement)?.[5]).includes(
        '"login_identifier":"removido"',
      ),
    true,
  );
});

test("rejects admin user creation without users edit permission", async (t) => {
  const app = express();
  app.use(express.json());
  app.use("/admin-runtime", createAdminRuntimeRouter(createAuth("VIEW")));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const response = await fetch(`http://127.0.0.1:${address.port}/admin-runtime/users`, {
    method: "POST",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ name: "Avaliador TCC", loginIdentifier: "tcc-tester", profileId: ID }),
  });

  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "PERMISSION_DENIED");

  const deleteResponse = await fetch(`http://127.0.0.1:${address.port}/admin-runtime/users`, {
    method: "DELETE",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ targetUserIds: [ID] }),
  });

  assert.equal(deleteResponse.status, 403);
  assert.equal((await deleteResponse.json()).error.code, "PERMISSION_DENIED");

  const nameResponse = await fetch(`http://127.0.0.1:${address.port}/admin-runtime/users/${ID}`, {
    method: "PATCH",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ name: "Nome atualizado" }),
  });

  assert.equal(nameResponse.status, 403);
  assert.equal((await nameResponse.json()).error.code, "PERMISSION_DENIED");

  const resetResponse = await fetch(
    `http://127.0.0.1:${address.port}/admin-runtime/users/password-setup/reset`,
    {
      method: "POST",
      headers: {
        authorization: "Bearer synthetic",
        "content-type": "application/json",
      },
      body: JSON.stringify({ targetUserIds: [ID] }),
    },
  );

  assert.equal(resetResponse.status, 403);
  assert.equal((await resetResponse.json()).error.code, "PERMISSION_DENIED");
});

test("maps concurrent admin user login conflicts to a duplicate response", async (t) => {
  const executor: DatabaseQueryExecutor = {
    async query<Row extends Record<string, unknown>>(statement: string) {
      let rows: Record<string, unknown>[] = [];
      if (statement.includes("FROM public.admin_profiles")) {
        rows = [{ name: "Admin", systemRole: "admin" }];
      }
      if (statement.includes("INSERT INTO public.admin_user_profiles")) {
        throw {
          code: "23505",
          constraint: "admin_user_profiles_login_identifier_uidx",
        };
      }
      return { rows: rows as unknown as Row[], count: rows.length };
    },
  };
  t.mock.method(
    database,
    "transaction",
    async <Result>(work: (executor: DatabaseQueryExecutor) => Promise<Result>) => work(executor),
  );

  const app = express();
  app.use(express.json());
  app.use("/admin-runtime", createAdminRuntimeRouter(auth));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const response = await fetch(`http://127.0.0.1:${address.port}/admin-runtime/users`, {
    method: "POST",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ name: "Avaliador TCC", loginIdentifier: "tcc-tester", profileId: ID }),
  });

  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, "ADMIN_USER_ALREADY_EXISTS");
});
