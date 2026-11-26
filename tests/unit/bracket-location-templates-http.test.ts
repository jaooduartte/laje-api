import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";

import express from "express";

process.env.NODE_ENV = "test";
process.env.PORT = "3000";
process.env.DATABASE_URL = "postgresql://laje:laje@localhost:5432/laje";
process.env.CORS_ORIGINS = "http://localhost:8080";
process.env.AUTH_ENABLED = "false";
process.env.AWS_ENABLED = "false";
process.env.MAIL_ENABLED = "false";

const [{ database }, { createBracketOperationsRouter }, { errorHandler }] = await Promise.all([
  import("../../src/database/index.js"),
  import("../../src/modules/brackets/bracket-operations.routes.js"),
  import("../../src/common/middlewares/error-handler.middleware.js"),
]);

import type { AuthService } from "../../src/modules/auth/auth.service.js";
import type { DatabaseQueryExecutor, DatabaseRow } from "../../src/database/types.js";

const locationTemplateId = "b742e232-4c2f-48b2-9ed1-97db503db932";
const sportId = "2ab43085-b833-48da-a716-932008cf2d72";
const userId = "a6d2b658-dedc-4fbb-8143-18111cb130fe";
const principal = {
  userId,
  sessionId: "1998933e-8b37-412a-8f5a-a992cb8c4484",
  user: {
    id: userId,
    email: "qa@example.invalid",
    role: "admin" as const,
    profile: null,
    permissions: [{ scope: "matches", level: "EDIT" as const }],
    canAccessAdminPanel: true,
  },
};

test("routes AWS bracket location template save and delete through PostgreSQL", async (t) => {
  const queries: Array<{ sql: string; values: readonly unknown[] }> = [];
  const query = async <Row extends DatabaseRow = DatabaseRow>(
    sql: string,
    values: readonly unknown[] = [],
  ) => {
    queries.push({ sql, values });
    if (sql.includes("save_championship_bracket_location_template")) {
      return { rows: [{ result: locationTemplateId }] as unknown as Row[], count: 1 };
    }
    if (sql.includes("DELETE FROM public.championship_bracket_location_templates")) {
      return { rows: [{ result: locationTemplateId }] as unknown as Row[], count: 1 };
    }
    return { rows: [] as Row[], count: 0 };
  };

  t.mock.method(
    database,
    "transaction",
    async <T>(work: (executor: DatabaseQueryExecutor) => Promise<T>): Promise<T> => work({ query }),
  );
  const authService = {
    authenticateAccessToken: async () => principal,
  } as unknown as AuthService;

  const app = express();
  app.use(express.json());
  app.use("/bracket-operations", createBracketOperationsRouter(authService));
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
  const root = "http://127.0.0.1:" + address.port + "/bracket-operations/";
  const headers = { authorization: "Bearer test", "content-type": "application/json" };
  const saveInput = {
    input: {
      id: null,
      name: "Centro Esportivo",
      courts: [{ name: "Quadra 1", sport_ids: [sportId] }],
    },
  };

  const save = await fetch(root + "location-template-save", {
    method: "POST",
    headers,
    body: JSON.stringify(saveInput),
  });
  assert.equal(save.status, 200);
  assert.deepEqual(await save.json(), { data: locationTemplateId });

  const saveQuery = queries.find(({ sql }) =>
    sql.includes("save_championship_bracket_location_template"),
  );
  assert.ok(saveQuery);
  assert.deepEqual(saveQuery.values[0], saveInput.input);
  assert.equal(typeof saveQuery.values[0], "object");
  assert.ok(
    queries.some(
      ({ sql, values }) =>
        sql.includes("set_config('laje.request_user_id'") && values[0] === userId,
    ),
  );

  const deleteRequest = await fetch(root + "location-template-delete", {
    method: "POST",
    headers,
    body: JSON.stringify({ input: { id: locationTemplateId } }),
  });
  assert.equal(deleteRequest.status, 200);
  assert.deepEqual(await deleteRequest.json(), { data: locationTemplateId });
  assert.ok(
    queries.some(({ sql }) =>
      sql.includes("public.has_admin_tab_access('matches'::public.admin_panel_tab, true)"),
    ),
  );

  const savesBeforeInvalid = queries.filter(({ sql }) =>
    sql.includes("save_championship_bracket_location_template"),
  ).length;
  const invalid = await fetch(root + "location-template-save", {
    method: "POST",
    headers,
    body: JSON.stringify({ input: { name: "Centro Esportivo", courts: [] } }),
  });
  assert.equal(invalid.status, 422);
  assert.equal(
    queries.filter(({ sql }) => sql.includes("save_championship_bracket_location_template")).length,
    savesBeforeInvalid,
  );
});
