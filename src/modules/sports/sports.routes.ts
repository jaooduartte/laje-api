import { Router } from "express";

import { ApiError } from "../../common/errors/api-error.js";
import {
  requireInteger,
  requireRecord,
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

interface WalkoverConfigurationInput {
  seasonYear: number;
  winnerPoints: number | null;
  winnerSetCount: number | null;
  updateFinishedWalkovers: boolean;
}

interface ChampionshipSportRow extends DatabaseRow {
  id: string;
  championshipId: string;
  sportId: string;
  currentSeasonYear: number;
  resultRule: string;
  walkoverWinnerPoints: number | null;
  walkoverWinnerSetCount: number | null;
  showEstimatedStartTimeOnCards?: boolean;
}

function parseDefaultMatchDuration(body: unknown): number {
  const payload = requireRecord(body);
  return requireInteger(payload.defaultMatchDurationMinutes, "defaultMatchDurationMinutes", {
    min: 1,
    max: 1440,
  });
}

function parseEstimatedStartTime(body: unknown): boolean {
  const payload = requireRecord(body);
  if (typeof payload.showEstimatedStartTimeOnCards !== "boolean") {
    throw new ApiError(
      422,
      "VALIDATION_ERROR",
      "O campo showEstimatedStartTimeOnCards deve ser booleano.",
    );
  }
  return payload.showEstimatedStartTimeOnCards;
}

function parseWalkoverConfiguration(body: unknown): WalkoverConfigurationInput {
  const payload = requireRecord(body);
  if (!("walkoverWinnerPoints" in payload)) {
    throw new ApiError(422, "VALIDATION_ERROR", "Informe walkoverWinnerPoints.");
  }
  if (typeof payload.updateFinishedWalkovers !== "boolean") {
    throw new ApiError(
      422,
      "VALIDATION_ERROR",
      "O campo updateFinishedWalkovers deve ser booleano.",
    );
  }

  return {
    seasonYear: requireInteger(payload.seasonYear, "seasonYear", { min: 2000, max: 2100 }),
    winnerPoints:
      payload.walkoverWinnerPoints === null
        ? null
        : requireInteger(payload.walkoverWinnerPoints, "walkoverWinnerPoints", { min: 1 }),
    winnerSetCount:
      payload.walkoverWinnerSetCount == null
        ? null
        : requireInteger(payload.walkoverWinnerSetCount, "walkoverWinnerSetCount", { min: 1 }),
    updateFinishedWalkovers: payload.updateFinishedWalkovers,
  };
}

async function insertSportAudit(
  executor: DatabaseQueryExecutor,
  request: AuthenticatedRequest,
  resourceTable: string,
  recordId: string,
  description: string,
  previousData: DatabaseRow,
  nextData: DatabaseRow,
): Promise<void> {
  const principal = request.authPrincipal;
  await executor.query(
    `INSERT INTO public.admin_action_logs
      (actor_user_id, actor_email, actor_role, action_type, resource_table, record_id, description, old_data, new_data, metadata, actor_name)
     VALUES ($1, $2, $3::public.app_role, 'UPDATE'::public.admin_action_type, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10)`,
    [
      principal?.userId ?? null,
      principal?.user.email ?? null,
      principal?.user.role ?? null,
      resourceTable,
      recordId,
      description,
      previousData,
      nextData,
      { source: "laje-api" },
      principal?.user.name ?? null,
    ],
  );
}

async function getChampionshipSportForUpdate(
  executor: DatabaseQueryExecutor,
  championshipSportId: string,
): Promise<ChampionshipSportRow> {
  const result = await executor.query<ChampionshipSportRow>(
    `SELECT
       championship_sports.id::text AS id,
       championship_sports.championship_id::text AS "championshipId",
       championship_sports.sport_id::text AS "sportId",
       championships.current_season_year AS "currentSeasonYear",
       championship_sports.result_rule::text AS "resultRule",
       championship_sports.walkover_winner_points AS "walkoverWinnerPoints",
       championship_sports.walkover_winner_set_count AS "walkoverWinnerSetCount",
       championship_sports.show_estimated_start_time_on_cards AS "showEstimatedStartTimeOnCards"
     FROM public.championship_sports
     JOIN public.championships
       ON championships.id = championship_sports.championship_id
     WHERE championship_sports.id = $1::uuid
     FOR UPDATE OF championship_sports`,
    [championshipSportId],
  );
  const championshipSport = result.rows[0];
  if (!championshipSport) {
    throw new ApiError(
      404,
      "CHAMPIONSHIP_SPORT_NOT_FOUND",
      "Modalidade do campeonato não encontrada.",
    );
  }
  return championshipSport;
}

async function setRequestUser(executor: DatabaseQueryExecutor, request: AuthenticatedRequest) {
  const userId = request.authPrincipal?.userId;
  if (!userId) {
    throw new ApiError(401, "ACCESS_TOKEN_REQUIRED", "Autenticação obrigatória.");
  }
  await executor.query("SELECT set_config('laje.request_user_id', $1, true)", [userId]);
}

export function createSportsRouter(authService: AuthService): Router {
  const router = Router();
  const requireAuthentication = createRequireAuthentication(authService);
  const requireSportsEdit = [requireAuthentication, requirePermission("sports", "EDIT")] as const;

  router.patch(
    "/sports/:sportId/default-match-duration",
    ...requireSportsEdit,
    async (request, response, next) => {
      try {
        const sportId = requireUuid(request.params.sportId, "sportId");
        const defaultMatchDurationMinutes = parseDefaultMatchDuration(request.body);
        const updatedSport = await database.transaction(async (transaction) => {
          const authenticatedRequest = request as AuthenticatedRequest;
          await setRequestUser(transaction, authenticatedRequest);
          const existingResult = await transaction.query<DatabaseRow>(
            `SELECT id::text AS id, name, default_match_duration_minutes AS "defaultMatchDurationMinutes"
           FROM public.sports
           WHERE id = $1::uuid
           FOR UPDATE`,
            [sportId],
          );
          const existingSport = existingResult.rows[0];
          if (!existingSport) {
            throw new ApiError(404, "SPORT_NOT_FOUND", "Modalidade não encontrada.");
          }

          const updateResult = await transaction.query<DatabaseRow>(
            `UPDATE public.sports
           SET default_match_duration_minutes = $2
           WHERE id = $1::uuid
           RETURNING id::text AS id, name, default_match_duration_minutes AS "defaultMatchDurationMinutes"`,
            [sportId, defaultMatchDurationMinutes],
          );
          const sport = updateResult.rows[0];
          if (!sport) {
            throw new ApiError(404, "SPORT_NOT_FOUND", "Modalidade não encontrada.");
          }

          await transaction.query(
            `UPDATE public.championship_sports
           SET default_match_duration_minutes = $2
           WHERE sport_id = $1::uuid
             AND default_match_duration_minutes IS DISTINCT FROM $2`,
            [sportId, defaultMatchDurationMinutes],
          );

          if (Number(existingSport.defaultMatchDurationMinutes) !== defaultMatchDurationMinutes) {
            await insertSportAudit(
              transaction,
              authenticatedRequest,
              "public.sports",
              sportId,
              "Duração padrão da modalidade atualizada.",
              existingSport,
              sport,
            );
          }
          return sport;
        });

        response.status(200).json({ data: updatedSport });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/championship-sports/:championshipSportId/estimated-start-time",
    ...requireSportsEdit,
    async (request, response, next) => {
      try {
        const championshipSportId = requireUuid(
          request.params.championshipSportId,
          "championshipSportId",
        );
        const showEstimatedStartTimeOnCards = parseEstimatedStartTime(request.body);
        const setting = await database.transaction(async (transaction) => {
          const authenticatedRequest = request as AuthenticatedRequest;
          await setRequestUser(transaction, authenticatedRequest);
          const existingSetting = await getChampionshipSportForUpdate(
            transaction,
            championshipSportId,
          );
          const updateResult = await transaction.query<DatabaseRow>(
            `UPDATE public.championship_sports
             SET show_estimated_start_time_on_cards = $2
             WHERE id = $1::uuid
             RETURNING id::text AS id,
               show_estimated_start_time_on_cards AS "showEstimatedStartTimeOnCards"`,
            [championshipSportId, showEstimatedStartTimeOnCards],
          );
          const updatedSetting = updateResult.rows[0];
          if (!updatedSetting) {
            throw new ApiError(
              404,
              "CHAMPIONSHIP_SPORT_NOT_FOUND",
              "Modalidade do campeonato não encontrada.",
            );
          }

          if (existingSetting.showEstimatedStartTimeOnCards !== showEstimatedStartTimeOnCards) {
            await insertSportAudit(
              transaction,
              authenticatedRequest,
              "public.championship_sports",
              championshipSportId,
              "Configuração de horário estimado nos cards atualizada.",
              existingSetting,
              updatedSetting,
            );
          }
          return updatedSetting;
        });

        response.status(200).json({ data: setting });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/championship-sports/:championshipSportId/walkover-configuration",
    ...requireSportsEdit,
    async (request, response, next) => {
      try {
        const championshipSportId = requireUuid(
          request.params.championshipSportId,
          "championshipSportId",
        );
        const input = parseWalkoverConfiguration(request.body);
        const result = await database.transaction(async (transaction) => {
          const authenticatedRequest = request as AuthenticatedRequest;
          await setRequestUser(transaction, authenticatedRequest);
          const existingSetting = await getChampionshipSportForUpdate(
            transaction,
            championshipSportId,
          );
          if (existingSetting.currentSeasonYear !== input.seasonYear) {
            throw new ApiError(
              409,
              "WALKOVER_SEASON_MISMATCH",
              "A configuração de W.O. só pode ser aplicada à temporada atual.",
            );
          }
          if (input.updateFinishedWalkovers && input.winnerPoints == null) {
            throw new ApiError(
              422,
              "WALKOVER_POINTS_REQUIRED",
              "Defina a pontuação do W.O. antes de atualizar jogos já encerrados.",
            );
          }

          const updateResult = await transaction.query<DatabaseRow>(
            `UPDATE public.championship_sports
             SET walkover_winner_points = $2,
                 walkover_winner_set_count = CASE
                   WHEN result_rule::text = 'SETS' THEN COALESCE($3, walkover_winner_set_count)
                   ELSE walkover_winner_set_count
                 END
             WHERE id = $1::uuid
             RETURNING id::text AS id,
               walkover_winner_points AS "walkoverWinnerPoints",
               walkover_winner_set_count AS "walkoverWinnerSetCount"`,
            [championshipSportId, input.winnerPoints, input.winnerSetCount],
          );
          const updatedSetting = updateResult.rows[0];
          if (!updatedSetting) {
            throw new ApiError(
              404,
              "CHAMPIONSHIP_SPORT_NOT_FOUND",
              "Modalidade do campeonato não encontrada.",
            );
          }

          let updatedMatchesCount = 0;
          if (input.updateFinishedWalkovers) {
            const matchesResult = await transaction.query<{
              id: string;
            }>(
              `SELECT id::text AS id
               FROM public.matches
               WHERE championship_id = $1::uuid
                 AND sport_id = $2::uuid
                 AND season_year = $3
                 AND status = 'FINISHED'::public.match_status
                 AND is_walkover = true
                 AND is_double_walkover = false
                 AND walkover_loser_team_id IN (home_team_id, away_team_id)
               FOR UPDATE`,
              [existingSetting.championshipId, existingSetting.sportId, input.seasonYear],
            );
            const matchIds = matchesResult.rows.map((match) => match.id);

            if (matchIds.length > 0) {
              const resultRule = existingSetting.resultRule;
              const winnerSetCount =
                Number(
                  updatedSetting.walkoverWinnerSetCount ?? existingSetting.walkoverWinnerSetCount,
                ) || 1;
              const winnerPoints = Number(updatedSetting.walkoverWinnerPoints);

              if (resultRule === "SETS") {
                await transaction.query(
                  `DELETE FROM public.match_sets
                   WHERE match_id = ANY($1::uuid[])`,
                  [matchIds],
                );
                await transaction.query(
                  `INSERT INTO public.match_sets (match_id, set_number, home_points, away_points)
                   SELECT
                     matches.id,
                     generated_sets.set_number,
                     CASE WHEN matches.walkover_loser_team_id = matches.home_team_id THEN 0 ELSE $3 END,
                     CASE WHEN matches.walkover_loser_team_id = matches.away_team_id THEN 0 ELSE $3 END
                   FROM public.matches AS matches
                   CROSS JOIN generate_series(1, $2::integer) AS generated_sets(set_number)
                   WHERE matches.id = ANY($1::uuid[])`,
                  [matchIds, winnerSetCount, winnerPoints],
                );
              }

              const updatedMatches = await transaction.query<{ id: string }>(
                `UPDATE public.matches
                 SET home_score = CASE
                       WHEN $2::text = 'SETS'
                         THEN CASE WHEN walkover_loser_team_id = home_team_id THEN 0 ELSE $4 END
                       WHEN walkover_loser_team_id = home_team_id THEN 0
                       ELSE $3
                     END,
                     away_score = CASE
                       WHEN $2::text = 'SETS'
                         THEN CASE WHEN walkover_loser_team_id = away_team_id THEN 0 ELSE $4 END
                       WHEN walkover_loser_team_id = away_team_id THEN 0
                       ELSE $3
                     END,
                     current_set_home_score = NULL,
                     current_set_away_score = NULL,
                     home_yellow_cards = 0,
                     home_red_cards = 0,
                     home_blue_cards = 0,
                     home_two_minute_penalties = 0,
                     away_yellow_cards = 0,
                     away_red_cards = 0,
                     away_blue_cards = 0,
                     away_two_minute_penalties = 0,
                     home_penalty_score = NULL,
                     away_penalty_score = NULL,
                     resolved_tie_breaker_rule = NULL,
                     resolved_tie_break_winner_team_id = NULL
                 WHERE id = ANY($1::uuid[])
                 RETURNING id::text AS id`,
                [matchIds, resultRule, winnerPoints, winnerSetCount],
              );
              updatedMatchesCount = updatedMatches.rows.length;
            }
          }

          await insertSportAudit(
            transaction,
            authenticatedRequest,
            "public.championship_sports",
            championshipSportId,
            "Configuração de W.O. atualizada.",
            existingSetting,
            { ...updatedSetting, updatedMatchesCount },
          );

          return { updatedMatchesCount };
        });

        response.status(200).json({ data: result });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
