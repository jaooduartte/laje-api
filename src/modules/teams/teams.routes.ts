import { Router } from "express";

import { ApiError } from "../../common/errors/api-error.js";
import {
  requireEnum,
  requireRecord,
  requireString,
  requireUuid,
} from "../../common/validation/common.schema.js";
import { database } from "../../database/index.js";
import type { DatabaseQueryExecutor, DatabaseRow } from "../../database/types.js";
import {
  createRequireAuthentication,
  requirePermission,
  type AuthenticatedRequest,
} from "../auth/auth.middleware.js";
import type { AuthService } from "../auth/auth.service.js";

const TEAM_DIVISIONS = ["DIVISAO_PRINCIPAL", "DIVISAO_ACESSO"] as const;

function parseTeamInput(body: unknown) {
  const payload = requireRecord(body);
  const division =
    payload.division === null ? null : requireEnum(payload.division, "division", TEAM_DIVISIONS);

  return {
    name: requireString(payload.name, "name"),
    city: requireString(payload.city, "city"),
    division,
  };
}

function parseTeamActiveInput(body: unknown): boolean {
  const payload = requireRecord(body);
  if (typeof payload.isActive !== "boolean") {
    throw new ApiError(422, "VALIDATION_ERROR", "O campo isActive deve ser booleano.");
  }
  return payload.isActive;
}

async function insertTeamAudit(
  executor: DatabaseQueryExecutor,
  request: AuthenticatedRequest,
  actionType: "INSERT" | "UPDATE",
  description: string,
  oldTeam: DatabaseRow | null,
  team: DatabaseRow,
): Promise<void> {
  const principal = request.authPrincipal;
  await executor.query(
    `INSERT INTO public.admin_action_logs
      (actor_user_id, actor_email, actor_role, action_type, resource_table, record_id, description, old_data, new_data, metadata, actor_name)
     VALUES ($1, $2, $3::public.app_role, $4::public.admin_action_type, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11)`,
    [
      principal?.userId ?? null,
      principal?.user.email ?? null,
      principal?.user.role ?? null,
      actionType,
      "public.teams",
      String(team.id),
      description,
      oldTeam,
      team,
      { source: "laje-api" },
      principal?.user.name ?? null,
    ],
  );
}

export function createTeamsRouter(authService: AuthService): Router {
  const router = Router();
  const requireAuthentication = createRequireAuthentication(authService);
  const requireTeamsEdit = [requireAuthentication, requirePermission("teams", "EDIT")] as const;

  router.post("/", ...requireTeamsEdit, async (request, response, next) => {
    try {
      const input = parseTeamInput(request.body);
      const team = await database.transaction(async (transaction) => {
        const result = await transaction.query(
          `INSERT INTO public.teams (name, city, division, is_active)
           VALUES ($1, $2, $3::public.team_division, true)
           RETURNING id, name, city, division, is_active AS "isActive", created_at::text AS "createdAt"`,
          [input.name, input.city, input.division],
        );
        const createdTeam = result.rows[0];
        if (!createdTeam) {
          throw new ApiError(500, "TEAM_CREATION_FAILED", "Não foi possível criar a atlética.");
        }

        await insertTeamAudit(
          transaction,
          request as AuthenticatedRequest,
          "INSERT",
          "Atlética criada via laje-api.",
          null,
          createdTeam,
        );
        return createdTeam;
      });

      response.status(201).json({ data: team });
    } catch (error) {
      next(error);
    }
  });

  router.put("/:teamId", ...requireTeamsEdit, async (request, response, next) => {
    try {
      const teamId = requireUuid(request.params.teamId, "teamId");
      const input = parseTeamInput(request.body);
      const team = await database.transaction(async (transaction) => {
        const existing = await transaction.query(
          `SELECT id, name, city, division, is_active AS "isActive", created_at::text AS "createdAt"
           FROM public.teams
           WHERE id = $1
           FOR UPDATE`,
          [teamId],
        );
        const oldTeam = existing.rows[0];
        if (!oldTeam) {
          throw new ApiError(404, "TEAM_NOT_FOUND", "Atlética não encontrada.");
        }

        const result = await transaction.query(
          `UPDATE public.teams
           SET name = $2, city = $3, division = $4::public.team_division
           WHERE id = $1
           RETURNING id, name, city, division, is_active AS "isActive", created_at::text AS "createdAt"`,
          [teamId, input.name, input.city, input.division],
        );
        const updatedTeam = result.rows[0];
        if (!updatedTeam) {
          throw new ApiError(404, "TEAM_NOT_FOUND", "Atlética não encontrada.");
        }

        await insertTeamAudit(
          transaction,
          request as AuthenticatedRequest,
          "UPDATE",
          "Atlética atualizada via laje-api.",
          oldTeam,
          updatedTeam,
        );
        return updatedTeam;
      });

      response.status(200).json({ data: team });
    } catch (error) {
      next(error);
    }
  });

  router.patch("/:teamId/active", ...requireTeamsEdit, async (request, response, next) => {
    try {
      const teamId = requireUuid(request.params.teamId, "teamId");
      const isActive = parseTeamActiveInput(request.body);
      const team = await database.transaction(async (transaction) => {
        const existing = await transaction.query(
          `SELECT id, name, city, division, is_active AS "isActive", created_at::text AS "createdAt"
           FROM public.teams
           WHERE id = $1
           FOR UPDATE`,
          [teamId],
        );
        const oldTeam = existing.rows[0];
        if (!oldTeam) {
          throw new ApiError(404, "TEAM_NOT_FOUND", "Atlética não encontrada.");
        }

        const result = await transaction.query(
          `UPDATE public.teams
           SET is_active = $2
           WHERE id = $1
           RETURNING id, name, city, division, is_active AS "isActive", created_at::text AS "createdAt"`,
          [teamId, isActive],
        );
        const updatedTeam = result.rows[0];
        if (!updatedTeam) {
          throw new ApiError(404, "TEAM_NOT_FOUND", "Atlética não encontrada.");
        }

        await insertTeamAudit(
          transaction,
          request as AuthenticatedRequest,
          "UPDATE",
          isActive ? "Atlética reativada via laje-api." : "Atlética inativada via laje-api.",
          oldTeam,
          updatedTeam,
        );
        return updatedTeam;
      });

      response.status(200).json({ data: team });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
