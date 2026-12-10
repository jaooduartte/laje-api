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

const [{ database }, { errorHandler }, { createBracketOperationsRouter }] = await Promise.all([
  import("../../src/database/index.js"),
  import("../../src/common/middlewares/error-handler.middleware.js"),
  import("../../src/modules/brackets/bracket-operations.routes.js"),
]);
import type { AuthService } from "../../src/modules/auth/auth.service.js";
import type { DatabaseQueryExecutor } from "../../src/database/types.js";

const ID = "b37e22a1-8181-43b2-98a1-29db7e864f0a";
const principal = {
  userId: ID,
  sessionId: ID,
  user: {
    id: ID,
    name: "Admin",
    email: null,
    role: "admin" as const,
    profile: null,
    permissions: [{ scope: "matches", level: "EDIT" as const }],
    canAccessAdminPanel: true,
  },
};
const authService = {
  authenticateAccessToken: async () => principal,
} as unknown as AuthService;

test("returns an empty schedule slot list when the selected court is not configured for the date", async (t) => {
  const executor: DatabaseQueryExecutor = {
    async query<Row extends Record<string, unknown>>(statement: string) {
      if (statement.includes("SELECT set_config('laje.request_user_id'")) {
        return { rows: [] as Row[], count: 0 };
      }
      if (statement.includes("SELECT id, status FROM public.matches")) {
        return { rows: [{ id: ID, status: "SCHEDULED" }] as unknown as Row[], count: 1 };
      }
      if (statement.includes("list_editable_match_schedule_slots")) {
        throw Object.assign(
          new Error(
            "A quadra selecionada não está disponível para esta modalidade no dia informado.",
          ),
          { code: "P0001" },
        );
      }
      return { rows: [] as Row[], count: 0 };
    },
  };

  t.mock.method(
    database,
    "transaction",
    async <Result>(work: (transaction: DatabaseQueryExecutor) => Promise<Result>) => work(executor),
  );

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

  const response = await fetch(
    `http://127.0.0.1:${address.port}/bracket-operations/editable-schedule-slots`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer synthetic",
      },
      body: JSON.stringify({
        input: {
          match_id: ID,
          target_date: "2026-10-30",
          target_location: "Ginásio",
          target_court_name: "Quadra 1",
        },
      }),
    },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: [] });
});
