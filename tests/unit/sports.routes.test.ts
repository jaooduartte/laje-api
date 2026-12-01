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

const [{ database }, { createSportsRouter }, { errorHandler }] = await Promise.all([
  import("../../src/database/index.js"),
  import("../../src/modules/sports/sports.routes.js"),
  import("../../src/common/middlewares/error-handler.middleware.js"),
]);

import type { AuthService } from "../../src/modules/auth/auth.service.js";
import type {
  DatabaseQueryExecutor,
  DatabaseQueryResult,
  DatabaseRow,
} from "../../src/database/types.js";

const USER_ID = "19c1b5ae-ffdb-4b36-bd44-4f82c7d891";
const SPORT_ID = "5fc1e02d-2920-4e9b-b7f8-48e1c95febf3";
const CHAMPIONSHIP_SPORT_ID = "bc60d5e7-e6e4-4a38-8dd0-c3e81e961129";
const MATCH_IDS = ["a803a56d-bab8-44bf-960c-e2b88db465dd", "d4572d3a-60b6-4d1d-9df7-2a4ad313fc4a"];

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
  app.use(createSportsRouter(createAuthService(permissions)));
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
  return `http://127.0.0.1:${address.port}`;
}

function requestHeaders() {
  return {
    authorization: "Bearer synthetic",
    "content-type": "application/json",
  };
}

test("sport duration updates the global default, championship defaults, and audit log", async (t) => {
  const updates: Array<{ statement: string; parameters: readonly unknown[] }> = [];
  const audits: unknown[][] = [];
  const query = async <Row extends DatabaseRow = DatabaseRow>(
    statement: string,
    parameters: readonly unknown[] = [],
  ): Promise<DatabaseQueryResult<Row>> => {
    updates.push({ statement, parameters });
    if (statement.includes("FROM public.sports") && statement.includes("FOR UPDATE")) {
      return {
        rows: [
          {
            id: SPORT_ID,
            name: "Futebol Society",
            defaultMatchDurationMinutes: 30,
          } as unknown as Row,
        ],
        count: 1,
      };
    }
    if (statement.includes("UPDATE public.sports")) {
      return {
        rows: [
          {
            id: SPORT_ID,
            name: "Futebol Society",
            defaultMatchDurationMinutes: 45,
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

  const url = await createTestServer(t, () => [{ scope: "sports", level: "EDIT" }]);
  const response = await fetch(`${url}/sports/${SPORT_ID}/default-match-duration`, {
    method: "PATCH",
    headers: requestHeaders(),
    body: JSON.stringify({ defaultMatchDurationMinutes: 45 }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    data: {
      id: SPORT_ID,
      name: "Futebol Society",
      defaultMatchDurationMinutes: 45,
    },
  });
  assert.ok(
    updates.some(
      ({ statement, parameters }) =>
        statement.includes("UPDATE public.championship_sports") &&
        parameters[0] === SPORT_ID &&
        parameters[1] === 45,
    ),
  );
  assert.equal(audits.length, 1);
});

test("estimated card time requires sports edit access and saves a boolean setting", async (t) => {
  let transactionCalls = 0;
  const query = async <Row extends DatabaseRow = DatabaseRow>(
    statement: string,
  ): Promise<DatabaseQueryResult<Row>> => {
    if (statement.includes("set_config")) return { rows: [], count: 0 };
    if (statement.includes("FOR UPDATE OF championship_sports")) {
      return {
        rows: [
          {
            id: CHAMPIONSHIP_SPORT_ID,
            championshipId: "championship-1",
            sportId: SPORT_ID,
            currentSeasonYear: 2026,
            resultRule: "POINTS",
            walkoverWinnerPoints: 3,
            walkoverWinnerSetCount: 1,
            showEstimatedStartTimeOnCards: true,
          } as unknown as Row,
        ],
        count: 1,
      };
    }
    if (statement.includes("UPDATE public.championship_sports")) {
      return {
        rows: [
          {
            id: CHAMPIONSHIP_SPORT_ID,
            showEstimatedStartTimeOnCards: false,
          } as unknown as Row,
        ],
        count: 1,
      };
    }
    return { rows: [], count: 0 };
  };

  t.mock.method(
    database,
    "transaction",
    async <T>(work: (executor: DatabaseQueryExecutor) => Promise<T>): Promise<T> => {
      transactionCalls += 1;
      return work({ query });
    },
  );

  let permissions: Array<{ scope: string; level: "EDIT" | "VIEW" | "NONE" }> = [];
  const url = await createTestServer(t, () => permissions);
  const denied = await fetch(
    `${url}/championship-sports/${CHAMPIONSHIP_SPORT_ID}/estimated-start-time`,
    {
      method: "PATCH",
      headers: requestHeaders(),
      body: JSON.stringify({ showEstimatedStartTimeOnCards: false }),
    },
  );
  assert.equal(denied.status, 403);
  assert.equal(transactionCalls, 0);

  permissions = [{ scope: "sports", level: "EDIT" }];
  const saved = await fetch(
    `${url}/championship-sports/${CHAMPIONSHIP_SPORT_ID}/estimated-start-time`,
    {
      method: "PATCH",
      headers: requestHeaders(),
      body: JSON.stringify({ showEstimatedStartTimeOnCards: false }),
    },
  );
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), {
    data: { id: CHAMPIONSHIP_SPORT_ID, showEstimatedStartTimeOnCards: false },
  });
});

test("walkover max points update only the configuration when finished matches are preserved", async (t) => {
  const statements: string[] = [];
  const query = async <Row extends DatabaseRow = DatabaseRow>(
    statement: string,
  ): Promise<DatabaseQueryResult<Row>> => {
    statements.push(statement);
    if (statement.includes("FOR UPDATE OF championship_sports")) {
      return {
        rows: [
          {
            id: CHAMPIONSHIP_SPORT_ID,
            championshipId: "championship-1",
            sportId: SPORT_ID,
            currentSeasonYear: 2026,
            resultRule: "POINTS",
            walkoverWinnerPoints: 3,
            walkoverWinnerSetCount: 1,
            showEstimatedStartTimeOnCards: false,
          } as unknown as Row,
        ],
        count: 1,
      };
    }
    if (statement.includes("UPDATE public.championship_sports")) {
      return {
        rows: [
          {
            id: CHAMPIONSHIP_SPORT_ID,
            walkoverWinnerPoints: 5,
            walkoverWinnerSetCount: 1,
          } as unknown as Row,
        ],
        count: 1,
      };
    }
    return { rows: [], count: 0 };
  };

  t.mock.method(
    database,
    "transaction",
    async <T>(work: (executor: DatabaseQueryExecutor) => Promise<T>): Promise<T> => work({ query }),
  );

  const url = await createTestServer(t, () => [{ scope: "sports", level: "EDIT" }]);
  const response = await fetch(
    `${url}/championship-sports/${CHAMPIONSHIP_SPORT_ID}/walkover-configuration`,
    {
      method: "PATCH",
      headers: requestHeaders(),
      body: JSON.stringify({
        seasonYear: 2026,
        walkoverWinnerPoints: 5,
        walkoverWinnerSetCount: null,
        updateFinishedWalkovers: false,
      }),
    },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: { updatedMatchesCount: 0 } });
  assert.equal(
    statements.some((statement) => statement.includes("FROM public.matches")),
    false,
  );
});

test("walkover set configuration recalculates only finished single walkovers in the current season", async (t) => {
  const statements: Array<{ statement: string; parameters: readonly unknown[] }> = [];
  const query = async <Row extends DatabaseRow = DatabaseRow>(
    statement: string,
    parameters: readonly unknown[] = [],
  ): Promise<DatabaseQueryResult<Row>> => {
    statements.push({ statement, parameters });
    if (statement.includes("FOR UPDATE OF championship_sports")) {
      return {
        rows: [
          {
            id: CHAMPIONSHIP_SPORT_ID,
            championshipId: "championship-1",
            sportId: SPORT_ID,
            currentSeasonYear: 2026,
            resultRule: "SETS",
            walkoverWinnerPoints: 21,
            walkoverWinnerSetCount: 1,
            showEstimatedStartTimeOnCards: false,
          } as unknown as Row,
        ],
        count: 1,
      };
    }
    if (statement.includes("UPDATE public.championship_sports")) {
      return {
        rows: [
          {
            id: CHAMPIONSHIP_SPORT_ID,
            walkoverWinnerPoints: 21,
            walkoverWinnerSetCount: 2,
          } as unknown as Row,
        ],
        count: 1,
      };
    }
    if (statement.includes("FROM public.matches") && statement.includes("FOR UPDATE")) {
      return { rows: MATCH_IDS.map((id) => ({ id }) as unknown as Row), count: 2 };
    }
    if (statement.includes("UPDATE public.matches")) {
      return { rows: MATCH_IDS.map((id) => ({ id }) as unknown as Row), count: 2 };
    }
    return { rows: [], count: 0 };
  };

  t.mock.method(
    database,
    "transaction",
    async <T>(work: (executor: DatabaseQueryExecutor) => Promise<T>): Promise<T> => work({ query }),
  );

  const url = await createTestServer(t, () => [{ scope: "sports", level: "EDIT" }]);
  const response = await fetch(
    `${url}/championship-sports/${CHAMPIONSHIP_SPORT_ID}/walkover-configuration`,
    {
      method: "PATCH",
      headers: requestHeaders(),
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({
        seasonYear: 2026,
        walkoverWinnerPoints: 21,
        walkoverWinnerSetCount: 2,
        updateFinishedWalkovers: true,
      }),
    },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: { updatedMatchesCount: 2 } });
  assert.ok(
    statements.some(({ statement }) => statement.includes("DELETE FROM public.match_sets")),
  );
  assert.ok(
    statements.some(({ statement }) => statement.includes("INSERT INTO public.match_sets")),
  );
  const matchUpdate = statements.find(({ statement }) =>
    statement.includes("UPDATE public.matches"),
  );
  assert.ok(matchUpdate);
  assert.deepEqual(matchUpdate.parameters, [MATCH_IDS, "SETS", 21, 2]);
});

test("sport configuration rejects invalid values and requires sports edit access", async (t) => {
  let transactionCalls = 0;
  t.mock.method(database, "transaction", async () => {
    transactionCalls += 1;
    return null;
  });

  let permissions: Array<{ scope: string; level: "EDIT" | "VIEW" | "NONE" }> = [
    { scope: "sports", level: "VIEW" },
  ];
  const url = await createTestServer(t, () => permissions);
  const denied = await fetch(`${url}/sports/${SPORT_ID}/default-match-duration`, {
    method: "PATCH",
    headers: requestHeaders(),
    body: JSON.stringify({ defaultMatchDurationMinutes: 30 }),
  });
  assert.equal(denied.status, 403);

  permissions = [{ scope: "sports", level: "EDIT" }];
  const invalid = await fetch(`${url}/sports/${SPORT_ID}/default-match-duration`, {
    method: "PATCH",
    headers: requestHeaders(),
    body: JSON.stringify({ defaultMatchDurationMinutes: 30.5 }),
  });
  assert.equal(invalid.status, 422);
  assert.equal(transactionCalls, 0);
});
