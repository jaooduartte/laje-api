import { Router } from "express";

import {
  optionalEnum,
  optionalString,
  optionalUuid,
  parsePagination,
  requireRecord,
  requireString,
  requireUuid,
} from "../../common/validation/common.schema.js";
import { ApiError } from "../../common/errors/api-error.js";
import { database } from "../../database/index.js";
import {
  createRequireAuthentication,
  requirePermission,
  type AuthenticatedRequest,
} from "../auth/auth.middleware.js";
import { hashPassword } from "../auth/auth.crypto.js";
import type { AuthService } from "../auth/auth.service.js";

const ADMIN_ACTION_TYPES = ["INSERT", "UPDATE", "DELETE", "PASSWORD_CHANGED", "LOGIN"] as const;

function parseAdminUserInput(body: unknown) {
  const payload = requireRecord(body);
  const name = requireString(payload.name, "name");
  const loginIdentifier = requireString(payload.loginIdentifier, "loginIdentifier").toLowerCase();

  if (name.length < 3) {
    throw new ApiError(422, "VALIDATION_ERROR", "Informe um nome com ao menos 3 caracteres.");
  }

  if (loginIdentifier.includes(" ")) {
    throw new ApiError(422, "VALIDATION_ERROR", "O login não pode conter espaços.");
  }

  return {
    name,
    loginIdentifier,
    profileId: requireUuid(payload.profileId, "profileId"),
  };
}

function parseAdminUserIdsInput(body: unknown) {
  const payload = requireRecord(body);

  if (!Array.isArray(payload.targetUserIds)) {
    throw new ApiError(422, "VALIDATION_ERROR", "Informe os usuários administrativos.");
  }

  return {
    targetUserIds: Array.from(
      new Set(
        payload.targetUserIds.map((userId, index) => requireUuid(userId, `targetUserIds.${index}`)),
      ),
    ),
  };
}

function parseAdminUserUpdateInput(body: unknown) {
  const payload = requireRecord(body);
  const name = optionalString(payload.name, "name");
  const profileId = optionalUuid(payload.profileId, "profileId");
  const newPassword = payload.newPassword;

  if (name !== undefined && name.length < 3) {
    throw new ApiError(422, "VALIDATION_ERROR", "Informe um nome com ao menos 3 caracteres.");
  }

  if (
    newPassword !== undefined &&
    newPassword !== null &&
    newPassword !== "" &&
    (typeof newPassword !== "string" || newPassword.trim().length < 8 || newPassword.length > 128)
  ) {
    throw new ApiError(422, "VALIDATION_ERROR", "A senha deve ter entre 8 e 128 caracteres.");
  }

  const normalizedPassword =
    typeof newPassword === "string" && newPassword.length > 0 ? newPassword : undefined;

  if (name === undefined && profileId === undefined && normalizedPassword === undefined) {
    throw new ApiError(422, "VALIDATION_ERROR", "Informe ao menos uma alteração para o usuário.");
  }

  return { name, profileId, newPassword: normalizedPassword };
}

function isAdminLoginIdentifierUniqueViolation(error: unknown): boolean {
  if (typeof error != "object" || error == null) return false;

  const databaseError = error as { code?: string; constraint?: string };
  return (
    databaseError.code === "23505" &&
    databaseError.constraint === "admin_user_profiles_login_identifier_uidx"
  );
}

export function createAdminRuntimeRouter(authService: AuthService): Router {
  const router = Router();
  const requireAuthentication = createRequireAuthentication(authService);
  const requireUsersView = [requireAuthentication, requirePermission("users", "VIEW")] as const;
  const requireUsersEdit = [requireAuthentication, requirePermission("users", "EDIT")] as const;
  const requireLogsView = [requireAuthentication, requirePermission("logs", "VIEW")] as const;

  router.post("/users", ...requireUsersEdit, async (request, response, next) => {
    try {
      const input = parseAdminUserInput(request.body);
      const authenticatedRequest = request as AuthenticatedRequest;
      const principal = authenticatedRequest.authPrincipal;

      if (!principal) {
        throw new ApiError(401, "ACCESS_TOKEN_REQUIRED", "Authentication is required.");
      }

      const userId = await database.transaction(async (transaction) => {
        const profileResult = await transaction.query<{ name: string; systemRole: string | null }>(
          `SELECT name, system_role::text AS "systemRole"
           FROM public.admin_profiles
           WHERE id = $1::uuid
           LIMIT 1`,
          [input.profileId],
        );
        const profile = profileResult.rows[0];

        if (!profile) {
          throw new ApiError(
            404,
            "ADMIN_PROFILE_NOT_FOUND",
            "Perfil administrativo não encontrado.",
          );
        }

        const existingUserResult = await transaction.query(
          `SELECT 1
           FROM public.admin_user_profiles aup
           LEFT JOIN public.admin_auth_accounts aaa ON aaa.user_id = aup.user_id
           WHERE lower(aup.login_identifier) = $1
              OR lower(aaa.email) = $1
           LIMIT 1`,
          [input.loginIdentifier],
        );

        if (existingUserResult.rows.length > 0) {
          throw new ApiError(
            409,
            "ADMIN_USER_ALREADY_EXISTS",
            "Já existe um usuário com este login.",
          );
        }

        const insertedUserResult = await transaction.query<{ userId: string }>(
          `INSERT INTO public.admin_user_profiles (
             user_id, profile_id, name, login_identifier, password_status
           ) VALUES (
             gen_random_uuid(), $1::uuid, $2, $3, 'PENDING'::public.admin_user_password_status
           )
           RETURNING user_id::text AS "userId"`,
          [input.profileId, input.name, input.loginIdentifier],
        );
        const createdUserId = insertedUserResult.rows[0]?.userId;

        if (!createdUserId) {
          throw new ApiError(
            500,
            "ADMIN_USER_CREATION_FAILED",
            "Não foi possível criar o usuário.",
          );
        }

        if (profile.systemRole) {
          await transaction.query(
            `INSERT INTO public.user_roles (user_id, role)
             VALUES ($1::uuid, $2::public.app_role)
             ON CONFLICT (user_id, role) DO NOTHING`,
            [createdUserId, profile.systemRole],
          );
        }

        await transaction.query(
          `INSERT INTO public.admin_action_logs (
             actor_user_id, actor_email, actor_role, action_type,
             resource_table, record_id, description, old_data, new_data, metadata, actor_name
           ) VALUES (
             $1::uuid, $2, $3::public.app_role, 'INSERT'::public.admin_action_type,
             'auth.users', $4, $5, NULL, $6::jsonb, $7::jsonb, $8
           )`,
          [
            principal.userId,
            principal.user.email,
            principal.user.role,
            createdUserId,
            `Criou usuário administrativo: ${input.name}`,
            {
              name: input.name,
              login_identifier: input.loginIdentifier,
              profile_name: profile.name,
              password_status: "PENDING",
            },
            {
              source: "laje-api",
              target_user_id: createdUserId,
              target_user_name: input.name,
              target_user_login_identifier: input.loginIdentifier,
              profile_id: input.profileId,
              profile_name: profile.name,
              password_status: "PENDING",
              role: profile.systemRole,
            },
            principal.user.name,
          ],
        );

        return createdUserId;
      });

      response.status(201).json({ data: { userId } });
    } catch (error) {
      if (isAdminLoginIdentifierUniqueViolation(error)) {
        next(
          new ApiError(409, "ADMIN_USER_ALREADY_EXISTS", "Já existe um usuário com este login."),
        );
        return;
      }

      next(error);
    }
  });

  router.patch("/users/:userId", ...requireUsersEdit, async (request, response, next) => {
    try {
      const userId = requireUuid(request.params.userId, "userId");
      const input = parseAdminUserUpdateInput(request.body);
      const authenticatedRequest = request as AuthenticatedRequest;
      const principal = authenticatedRequest.authPrincipal;

      if (!principal) {
        throw new ApiError(401, "ACCESS_TOKEN_REQUIRED", "Authentication is required.");
      }

      const passwordHash = input.newPassword ? await hashPassword(input.newPassword) : null;

      const updated = await database.transaction(async (transaction) => {
        const currentResult = await transaction.query<{
          name: string;
          loginIdentifier: string;
          email: string | null;
          profileId: string;
          profileName: string | null;
          passwordStatus: string;
        }>(
          `SELECT
             aup.name,
             aup.login_identifier AS "loginIdentifier",
             aaa.email,
             aup.profile_id::text AS "profileId",
             ap.name AS "profileName",
             aup.password_status::text AS "passwordStatus"
           FROM public.admin_user_profiles aup
           LEFT JOIN public.admin_profiles ap ON ap.id = aup.profile_id
           LEFT JOIN public.admin_auth_accounts aaa ON aaa.user_id = aup.user_id
           WHERE aup.user_id = $1::uuid
           FOR UPDATE OF aup`,
          [userId],
        );
        const current = currentResult.rows[0];

        if (!current) {
          throw new ApiError(404, "ADMIN_USER_NOT_FOUND", "Usuário administrativo não encontrado.");
        }

        let nextProfile = {
          profileId: current.profileId,
          profileName: current.profileName,
          systemRole: null as string | null,
        };
        let hasProfileChanged = false;

        if (input.profileId !== undefined) {
          const profileResult = await transaction.query<{
            name: string;
            systemRole: string | null;
          }>(
            `SELECT name, system_role::text AS "systemRole"
             FROM public.admin_profiles
             WHERE id = $1::uuid
             LIMIT 1`,
            [input.profileId],
          );
          const profile = profileResult.rows[0];

          if (!profile) {
            throw new ApiError(
              404,
              "ADMIN_PROFILE_NOT_FOUND",
              "Perfil administrativo não encontrado.",
            );
          }

          hasProfileChanged = input.profileId !== current.profileId;
          nextProfile = {
            profileId: input.profileId,
            profileName: profile.name,
            systemRole: profile.systemRole,
          };
        }

        const nextName = input.name ?? current.name;
        const hasNameChanged = nextName !== current.name;
        const hasProfileDataChanged = hasNameChanged || hasProfileChanged;

        if (hasProfileDataChanged) {
          await transaction.query(
            `UPDATE public.admin_user_profiles
             SET name = $2, profile_id = $3::uuid, updated_at = now()
             WHERE user_id = $1::uuid`,
            [userId, nextName, nextProfile.profileId],
          );
        }

        if (hasProfileChanged) {
          await transaction.query("DELETE FROM public.user_roles WHERE user_id = $1::uuid", [
            userId,
          ]);

          if (nextProfile.systemRole) {
            await transaction.query(
              `INSERT INTO public.user_roles (user_id, role)
               VALUES ($1::uuid, $2::public.app_role)
               ON CONFLICT (user_id, role) DO NOTHING`,
              [userId, nextProfile.systemRole],
            );
          }
        }

        if (hasProfileDataChanged) {
          await transaction.query(
            `INSERT INTO public.admin_action_logs (
               actor_user_id, actor_email, actor_role, action_type,
               resource_table, record_id, description, old_data, new_data, metadata, actor_name
             ) VALUES (
               $1::uuid, $2, $3::public.app_role, 'UPDATE'::public.admin_action_type,
               'auth.users', $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9
             )`,
            [
              principal.userId,
              principal.user.email,
              principal.user.role,
              userId,
              hasProfileChanged
                ? `Atualizou perfil de acesso do usuário administrativo: ${nextName}`
                : `Atualizou nome do usuário administrativo: ${nextName}`,
              {
                name: current.name,
                login_identifier: current.loginIdentifier,
                email: current.email,
                profile_id: current.profileId,
                profile_name: current.profileName,
              },
              {
                name: nextName,
                login_identifier: current.loginIdentifier,
                email: current.email,
                profile_id: nextProfile.profileId,
                profile_name: nextProfile.profileName,
              },
              {
                source: "laje-api",
                target_user_id: userId,
                target_user_name: nextName,
                target_user_email: current.email,
                target_user_login_identifier: current.loginIdentifier,
                previous_profile_id: current.profileId,
                previous_profile_name: current.profileName,
                profile_id: nextProfile.profileId,
                profile_name: nextProfile.profileName,
                role: nextProfile.systemRole,
                previous_name: current.name,
                new_name: nextName,
              },
              principal.user.name,
            ],
          );
        }

        if (passwordHash) {
          await transaction.query(
            `INSERT INTO public.admin_auth_accounts (user_id, password_hash, password_changed_at)
             VALUES ($1::uuid, $2, now())
             ON CONFLICT (user_id) DO UPDATE SET
               password_hash = EXCLUDED.password_hash,
               password_changed_at = now(),
               updated_at = now()`,
            [userId, passwordHash],
          );
          await transaction.query(
            `UPDATE public.admin_user_profiles
             SET password_status = 'ACTIVE'::public.admin_user_password_status, updated_at = now()
             WHERE user_id = $1::uuid`,
            [userId],
          );
          await transaction.query(
            `UPDATE public.admin_auth_sessions
             SET revoked_at = now()
             WHERE user_id = $1::uuid AND id <> $2::uuid AND revoked_at IS NULL`,
            [userId, principal.sessionId],
          );
          await transaction.query(
            `INSERT INTO public.admin_action_logs (
               actor_user_id, actor_email, actor_role, action_type,
               resource_table, record_id, description, old_data, new_data, metadata, actor_name
             ) VALUES (
               $1::uuid, $2, $3::public.app_role, 'PASSWORD_CHANGED'::public.admin_action_type,
               'auth.users', $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9
             )`,
            [
              principal.userId,
              principal.user.email,
              principal.user.role,
              userId,
              `Alterou a senha do usuário administrativo: ${nextName}`,
              { password_status: current.passwordStatus },
              { password_status: "ACTIVE" },
              {
                source: "laje-api",
                target_user_id: userId,
                target_user_name: nextName,
                target_user_email: current.email,
                target_user_login_identifier: current.loginIdentifier,
                target_user_profile_name: nextProfile.profileName,
                password_status: "ACTIVE",
              },
              principal.user.name,
            ],
          );
        }

        return hasProfileDataChanged || passwordHash !== null;
      });

      response.status(200).json({ data: { updated } });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/users/password-setup/reset",
    ...requireUsersEdit,
    async (request, response, next) => {
      try {
        const input = parseAdminUserIdsInput(request.body);
        const authenticatedRequest = request as AuthenticatedRequest;
        const principal = authenticatedRequest.authPrincipal;

        if (!principal) {
          throw new ApiError(401, "ACCESS_TOKEN_REQUIRED", "Authentication is required.");
        }

        const resetCount = await database.transaction(async (transaction) => {
          const usersResult = await transaction.query<{
            userId: string;
            name: string;
            loginIdentifier: string;
            email: string | null;
            passwordStatus: string;
          }>(
            `SELECT
             aup.user_id::text AS "userId",
             aup.name,
             aup.login_identifier AS "loginIdentifier",
             aaa.email,
             aup.password_status::text AS "passwordStatus"
           FROM public.admin_user_profiles aup
           LEFT JOIN public.admin_auth_accounts aaa ON aaa.user_id = aup.user_id
           WHERE aup.user_id = ANY($1::uuid[])
             AND aup.user_id <> $2::uuid
           ORDER BY aup.user_id
           FOR UPDATE OF aup`,
            [input.targetUserIds, principal.userId],
          );

          const userUpdates = await Promise.allSettled(
            usersResult.rows.map(async (user) => {
              await transaction.query(
                `UPDATE public.admin_user_profiles
             SET password_status = 'PENDING'::public.admin_user_password_status, updated_at = now()
             WHERE user_id = $1::uuid`,
                [user.userId],
              );
              await transaction.query(
                `UPDATE public.admin_auth_accounts
             SET password_hash = NULL, password_changed_at = NULL, updated_at = now()
             WHERE user_id = $1::uuid`,
                [user.userId],
              );
              await transaction.query(
                `UPDATE public.admin_auth_sessions
             SET revoked_at = now()
             WHERE user_id = $1::uuid AND revoked_at IS NULL`,
                [user.userId],
              );
              await transaction.query(
                `INSERT INTO public.admin_action_logs (
               actor_user_id, actor_email, actor_role, action_type,
               resource_table, record_id, description, old_data, new_data, metadata, actor_name
             ) VALUES (
               $1::uuid, $2, $3::public.app_role, 'PASSWORD_CHANGED'::public.admin_action_type,
               'auth.users', $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9
             )`,
                [
                  principal.userId,
                  principal.user.email,
                  principal.user.role,
                  user.userId,
                  `Resetou a senha do usuário administrativo: ${user.name}`,
                  {
                    name: user.name,
                    login_identifier: user.loginIdentifier,
                    email: user.email,
                    password_status: user.passwordStatus,
                  },
                  { password_status: "PENDING" },
                  {
                    source: "laje-api",
                    target_user_id: user.userId,
                    target_user_name: user.name,
                    target_user_email: user.email,
                    target_user_login_identifier: user.loginIdentifier,
                    password_status: "PENDING",
                  },
                  principal.user.name,
                ],
              );
            }),
          );
          const userUpdateFailure = userUpdates.find((result) => result.status === "rejected");

          if (userUpdateFailure?.status === "rejected") {
            throw userUpdateFailure.reason;
          }

          return usersResult.rows.length;
        });

        response.status(200).json({ data: { resetCount } });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete("/users", ...requireUsersEdit, async (request, response, next) => {
    try {
      const input = parseAdminUserIdsInput(request.body);
      const authenticatedRequest = request as AuthenticatedRequest;
      const principal = authenticatedRequest.authPrincipal;

      if (!principal) {
        throw new ApiError(401, "ACCESS_TOKEN_REQUIRED", "Authentication is required.");
      }

      const deletedCount = await database.transaction(async (transaction) => {
        const usersResult = await transaction.query<{
          userId: string;
          name: string;
          loginIdentifier: string;
          email: string | null;
          profileName: string | null;
          passwordStatus: string;
        }>(
          `SELECT
             aup.user_id::text AS "userId",
             aup.name,
             aup.login_identifier AS "loginIdentifier",
             aaa.email,
             ap.name AS "profileName",
             aup.password_status::text AS "passwordStatus"
           FROM public.admin_user_profiles aup
           LEFT JOIN public.admin_auth_accounts aaa ON aaa.user_id = aup.user_id
           LEFT JOIN public.admin_profiles ap ON ap.id = aup.profile_id
           WHERE aup.user_id = ANY($1::uuid[])
             AND aup.user_id <> $2::uuid
           ORDER BY aup.user_id
           FOR UPDATE OF aup`,
          [input.targetUserIds, principal.userId],
        );

        const userDeletions = await Promise.allSettled(
          usersResult.rows.map(async (user) => {
            await transaction.query(
              `INSERT INTO public.admin_action_logs (
               actor_user_id, actor_email, actor_role, action_type,
               resource_table, record_id, description, old_data, new_data, metadata, actor_name
             ) VALUES (
               $1::uuid, $2, $3::public.app_role, 'DELETE'::public.admin_action_type,
               'auth.users', $4, $5, $6::jsonb, NULL, $7::jsonb, $8
             )`,
              [
                principal.userId,
                principal.user.email,
                principal.user.role,
                user.userId,
                `Removeu usuário administrativo: ${user.name}`,
                {
                  name: user.name,
                  login_identifier: user.loginIdentifier,
                  email: user.email,
                  profile_name: user.profileName,
                  password_status: user.passwordStatus,
                },
                {
                  source: "laje-api",
                  target_user_id: user.userId,
                  target_user_name: user.name,
                  target_user_email: user.email,
                  target_user_login_identifier: user.loginIdentifier,
                  profile_name: user.profileName,
                },
                principal.user.name,
              ],
            );

            await transaction.query("DELETE FROM public.user_roles WHERE user_id = $1::uuid", [
              user.userId,
            ]);
            await transaction.query(
              "DELETE FROM public.admin_user_profiles WHERE user_id = $1::uuid",
              [user.userId],
            );
          }),
        );
        const userDeletionFailure = userDeletions.find((result) => result.status === "rejected");

        if (userDeletionFailure?.status === "rejected") {
          throw userDeletionFailure.reason;
        }

        return usersResult.rows.length;
      });

      response.status(200).json({ data: { deletedCount } });
    } catch (error) {
      next(error);
    }
  });

  router.get("/users", ...requireUsersView, async (_request, response, next) => {
    try {
      const [usersResult, profilesResult] = await Promise.all([
        database.query(
          `SELECT
             aup.user_id AS "userId",
             aup.name,
             aaa.email,
             aup.login_identifier AS "loginIdentifier",
             aup.password_status AS "passwordStatus",
             ap.system_role AS role,
             aup.profile_id AS "profileId",
             ap.name AS "profileName",
             aup.created_at::text AS "createdAt",
             (
               SELECT max(log.created_at)::text
               FROM public.admin_action_logs log
               WHERE log.actor_user_id = aup.user_id
             ) AS "lastSignInAt"
           FROM public.admin_user_profiles aup
           JOIN public.admin_profiles ap ON ap.id = aup.profile_id
           LEFT JOIN public.admin_auth_accounts aaa ON aaa.user_id = aup.user_id
           ORDER BY aup.name ASC, aup.login_identifier ASC`,
        ),
        database.query(
          `SELECT
             ap.id AS "profileId",
             ap.name AS "profileName",
             ap.is_system AS "isSystem",
             jsonb_object_agg(
               tabs.admin_tab::text,
               COALESCE(app.access_level::text, 'NONE')
             ) AS permissions,
             ap.created_at::text AS "createdAt",
             ap.updated_at::text AS "updatedAt"
           FROM public.admin_profiles ap
           CROSS JOIN unnest(enum_range(NULL::public.admin_panel_tab))
             AS tabs(admin_tab)
           LEFT JOIN public.admin_profile_permissions app
             ON app.profile_id = ap.id
            AND app.admin_tab = tabs.admin_tab
           GROUP BY ap.id
           ORDER BY ap.is_system DESC, ap.name ASC`,
        ),
      ]);

      response.status(200).json({
        data: {
          users: usersResult.rows,
          profiles: profilesResult.rows,
        },
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/logs", ...requireLogsView, async (request, response, next) => {
    try {
      const { page, pageSize, offset } = parsePagination(request.query as Record<string, unknown>);
      const userId = optionalUuid(request.query.userId, "userId");
      const actionType = optionalEnum(request.query.actionType, "actionType", ADMIN_ACTION_TYPES);
      const search = optionalString(request.query.search, "search", 200);

      const parameters: unknown[] = [];
      const conditions = ["resource_table <> 'league_event_organizer_teams'"];

      if (userId) {
        parameters.push(userId);
        conditions.push(`actor_user_id = $${parameters.length}::uuid`);
      }

      if (actionType) {
        parameters.push(actionType);
        const placeholder = "$" + parameters.length;
        conditions.push(`action_type = ${placeholder}::public.admin_action_type`);
      }

      if (search) {
        parameters.push(`%${search}%`);
        const parameter = `$${parameters.length}`;
        conditions.push(
          `(
            resource_table ILIKE ${parameter}
            OR COALESCE(description, '') ILIKE ${parameter}
            OR COALESCE(actor_name, '') ILIKE ${parameter}
            OR COALESCE(actor_email, '') ILIKE ${parameter}
            OR COALESCE(record_id, '') ILIKE ${parameter}
          )`,
        );
      }

      parameters.push(pageSize, offset);
      const limitParameter = `$${parameters.length - 1}`;
      const offsetParameter = `$${parameters.length}`;

      const result = await database.query(
        `SELECT
           id,
           actor_user_id AS "actorUserId",
           actor_name AS "actorName",
           actor_email AS "actorEmail",
           actor_role AS "actorRole",
           action_type AS "actionType",
           resource_table AS "resourceTable",
           record_id AS "recordId",
           description,
           old_data AS "oldData",
           new_data AS "newData",
           metadata,
           created_at::text AS "createdAt",
           count(*) OVER()::int AS "totalCount"
         FROM public.admin_action_logs
         WHERE ${conditions.join(" AND ")}
         ORDER BY created_at DESC
         LIMIT ${limitParameter}
         OFFSET ${offsetParameter}`,
        parameters,
      );

      response.status(200).json({
        data: {
          page,
          pageSize,
          totalCount: Number(result.rows[0]?.totalCount ?? 0),
          logs: result.rows.map(({ totalCount: _totalCount, ...row }) => row),
        },
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
