import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import express from "express";

process.env.NODE_ENV = "test";
process.env.PORT = "3000";
process.env.DATABASE_URL = "postgresql://laje:laje@localhost:5432/laje";
process.env.CORS_ORIGINS = "http://localhost:8080";
process.env.AUTH_ENABLED = "false";
process.env.AWS_ENABLED = "false";
process.env.MAIL_ENABLED = "false";

const [{ database }, { createTeamsRouter }, { errorHandler }] = await Promise.all([
  import("../../src/database/index.js"),
  import("../../src/modules/teams/teams.routes.js"),
  import("../../src/common/middlewares/error-handler.middleware.js"),
]);

import type { AuthService } from "../../src/modules/auth/auth.service.js";
import type {
  DatabaseQueryExecutor,
  DatabaseQueryResult,
  DatabaseRow,
} from "../../src/database/types.js";

const USER_ID = "19c1b5ae-ffdb-4b36-bd62-a44f82c7d891";

function createAuthService(
  getPermissions: () => Array<{ scope: string; level: "EDIT" | "VIEW" | "NONE" }>,
) {
  return {
    authenticateAccessToken: async () => ({
      userId: USER_ID,
      sessionId: "9996e6b6-1a11-4f36-99bd-12849f883671",
      user: {
        id: USER_ID,
        name: "QA",
        email: "qa@example.invalid",
        role: "admin" as const,
        profile: null,
        permissions: getPermissions(),
        canAccessAdminPanel: true,
      },
    }),
  } as unknown as AuthService;
}

async function createTestServer(
  t: TestContext,
  permissions: () => Array<{ scope: string; level: "EDIT" | "VIEW" | "NONE" }>,
): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use("/teams", createTeamsRouter(createAuthService(permissions)));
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
  return `http://127.0.0.1:${address.port}/teams`;
}

test("LAJE AWS team creation accepts any city and each supported division", async (t) => {
  const inserts: unknown[][] = [];
  const audits: unknown[][] = [];
  let createdTeamCount = 0;
  const teamIds = [
    "5fc1e02d-2920-4e9b-b7f8-48e1c95febf3",
    "bc60d5e7-e6e4-4a38-8dd0-c3e81e961129",
    "a803a56d-bab8-44bf-960c-e2b88db465dd",
  ];
  const query = async <Row extends DatabaseRow = DatabaseRow>(
    statement: string,
    parameters: readonly unknown[] = [],
  ): Promise<DatabaseQueryResult<Row>> => {
    if (statement.includes("INSERT INTO public.teams")) {
      inserts.push([...parameters]);
      createdTeamCount += 1;
      const [name, city, division] = parameters;
      return {
        rows: [
          {
            id: teamIds[createdTeamCount - 1],
            name,
            city,
            division,
            isActive: true,
            createdAt: "2026-12-01T12:00:00.000Z",
          } as unknown as Row,
        ],
        count: 1,
      };
    }
    if (statement.includes("INSERT INTO public.admin_action_logs")) {
      audits.push([...parameters]);
    }
    return { rows: [], count: 0 };
  };

  t.mock.method(
    database,
    "transaction",
    async <T>(work: (executor: DatabaseQueryExecutor) => Promise<T>): Promise<T> => work({ query }),
  );

  const url = await createTestServer(t, () => [{ scope: "teams", level: "EDIT" }]);
  const inputs = [
    { name: "Atlética Curitiba", city: "Curitiba", division: "DIVISAO_PRINCIPAL" },
    { name: "Atlética Manaus", city: "Manaus", division: "DIVISAO_ACESSO" },
    { name: "Atlética Recife", city: "Recife", division: null },
  ];

  for (const input of inputs) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: "Bearer synthetic",
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 201);
    const body = (await response.json()) as { data: Record<string, unknown> };
    assert.equal(body.data.city, input.city);
    assert.equal(body.data.division, input.division);
  }

  assert.deepEqual(
    inserts,
    inputs.map((input) => [input.name, input.city, input.division]),
  );
  assert.equal(audits.length, inputs.length);
});

test("team creation validates divisions and requires teams edit permission", async (t) => {
  let transactionCalls = 0;
  let permissions: Array<{ scope: string; level: "EDIT" | "VIEW" | "NONE" }> = [
    { scope: "teams", level: "EDIT" },
  ];
  t.mock.method(database, "transaction", async () => {
    transactionCalls += 1;
    return null;
  });

  const url = await createTestServer(t, () => permissions);
  const invalidDivision = await fetch(url, {
    method: "POST",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ name: "Atlética", city: "Curitiba", division: "INTERLAJE" }),
  });
  assert.equal(invalidDivision.status, 422);

  permissions = [];
  const denied = await fetch(url, {
    method: "POST",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ name: "Atlética", city: "Curitiba", division: null }),
  });
  assert.equal(denied.status, 403);
  assert.equal(transactionCalls, 0);
});

test("team update saves a division change and audits the previous values", async (t) => {
  const teamId = "5fc1e02d-2920-4e9b-b7f8-48e1c95febf3";
  const previousTeam = {
    id: teamId,
    name: "Atlética Joinville",
    city: "Joinville",
    division: "DIVISAO_PRINCIPAL",
    isActive: true,
    createdAt: "2026-08-03T00:00:00.000Z",
  } as unknown as DatabaseRow;
  const updatedTeam = {
    ...previousTeam,
    division: "DIVISAO_ACESSO",
  };
  const updateParameters: unknown[][] = [];
  const auditParameters: unknown[][] = [];
  const query = async <Row extends DatabaseRow = DatabaseRow>(
    statement: string,
    parameters: readonly unknown[] = [],
  ): Promise<DatabaseQueryResult<Row>> => {
    if (statement.includes("FROM public.teams") && statement.includes("FOR UPDATE")) {
      return { rows: [previousTeam as unknown as Row], count: 1 };
    }
    if (statement.includes("UPDATE public.teams")) {
      updateParameters.push([...parameters]);
      return { rows: [updatedTeam as unknown as Row], count: 1 };
    }
    if (statement.includes("INSERT INTO public.admin_action_logs")) {
      auditParameters.push([...parameters]);
    }
    return { rows: [], count: 0 };
  };

  t.mock.method(
    database,
    "transaction",
    async <T>(work: (executor: DatabaseQueryExecutor) => Promise<T>): Promise<T> => work({ query }),
  );

  const url = await createTestServer(t, () => [{ scope: "teams", level: "EDIT" }]);
  const response = await fetch(`${url}/${teamId}`, {
    method: "PUT",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      name: "Atlética Joinville",
      city: "Joinville",
      division: "DIVISAO_ACESSO",
    }),
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as { data: Record<string, unknown> };
  assert.equal(body.data.division, "DIVISAO_ACESSO");
  assert.deepEqual(updateParameters, [
    [teamId, "Atlética Joinville", "Joinville", "DIVISAO_ACESSO"],
  ]);
  assert.equal(auditParameters.length, 1);
  const audit = auditParameters[0];
  assert.ok(audit);
  assert.equal(audit[3], "UPDATE");
  assert.deepEqual(audit[7], previousTeam);
  assert.deepEqual(audit[8], updatedTeam);
});

test("team activation update saves the new status and audits the transition", async (t) => {
  const teamId = "5fc1e02d-2920-4e9b-b7f8-48e1c95febf3";
  const previousTeam = {
    id: teamId,
    name: "Atlética Joinville",
    city: "Joinville",
    division: "DIVISAO_PRINCIPAL",
    isActive: true,
    createdAt: "2026-08-03T00:00:00.000Z",
  } as unknown as DatabaseRow;
  const updatedTeam = {
    ...previousTeam,
    isActive: false,
  };
  const updateParameters: unknown[][] = [];
  const auditParameters: unknown[][] = [];
  const query = async <Row extends DatabaseRow = DatabaseRow>(
    statement: string,
    parameters: readonly unknown[] = [],
  ): Promise<DatabaseQueryResult<Row>> => {
    if (statement.includes("FROM public.teams") && statement.includes("FOR UPDATE")) {
      return { rows: [previousTeam as unknown as Row], count: 1 };
    }
    if (statement.includes("UPDATE public.teams")) {
      updateParameters.push([...parameters]);
      return { rows: [updatedTeam as unknown as Row], count: 1 };
    }
    if (statement.includes("INSERT INTO public.admin_action_logs")) {
      auditParameters.push([...parameters]);
    }
    return { rows: [], count: 0 };
  };

  t.mock.method(
    database,
    "transaction",
    async <T>(work: (executor: DatabaseQueryExecutor) => Promise<T>): Promise<T> => work({ query }),
  );

  const url = await createTestServer(t, () => [{ scope: "teams", level: "EDIT" }]);
  const response = await fetch(`${url}/${teamId}/active`, {
    method: "PATCH",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ isActive: false }),
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as { data: Record<string, unknown> };
  assert.equal(body.data.isActive, false);
  assert.deepEqual(updateParameters, [[teamId, false]]);
  assert.equal(auditParameters.length, 1);
  const audit = auditParameters[0];
  assert.ok(audit);
  assert.equal(audit[3], "UPDATE");
  assert.equal(audit[6], "Atlética inativada via laje-api.");
  assert.deepEqual(audit[7], previousTeam);
  assert.deepEqual(audit[8], updatedTeam);
});

test("team activation update rejects invalid status and requires teams edit permission", async (t) => {
  let transactionCalls = 0;
  let permissions: Array<{ scope: string; level: "EDIT" | "VIEW" | "NONE" }> = [
    { scope: "teams", level: "EDIT" },
  ];
  t.mock.method(database, "transaction", async () => {
    transactionCalls += 1;
    return null;
  });

  const teamId = "5fc1e02d-2920-4e9b-b7f8-48e1c95febf3";
  const url = await createTestServer(t, () => permissions);
  const invalidStatus = await fetch(`${url}/${teamId}/active`, {
    method: "PATCH",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ isActive: "false" }),
  });
  assert.equal(invalidStatus.status, 422);

  permissions = [];
  const denied = await fetch(`${url}/${teamId}/active`, {
    method: "PATCH",
    headers: {
      authorization: "Bearer synthetic",
      "content-type": "application/json",
    },
    body: JSON.stringify({ isActive: false }),
  });
  assert.equal(denied.status, 403);
  assert.equal(transactionCalls, 0);
});
