// SOBRE A ARQUITETURA: Arquivo responsável por implementar o repositório de autenticação da API, incluindo a persistência e recuperação de contas administrativas, sessões e permissões no banco de dados. O repositório utiliza transações para garantir a consistência dos dados e registra logs de auditoria para ações críticas, como login e alteração de senha.
import type { DatabaseConnection, DatabaseQueryExecutor } from "../../database/types.js";
import { ApiError } from "../../common/errors/api-error.js";
import type {
  AdminPermission,
  AdminPermissionLevel,
  AdminRole,
  AuthAccountRecord,
  AuthRepositoryPort,
  AuthSessionRecord,
  AuthUser,
  CurrentAccountUpdate,
} from "./auth.types.js";

interface AccountRow extends Record<string, unknown> {
  user_id: string;
  login_identifier: string;
  password_status: string;
  name: string;
  email: string | null;
  password_hash: string | null;
}

interface ContextRow extends Record<string, unknown> {
  user_id: string;
  name: string;
  login_identifier: string;
  email: string | null;
  password_status: string;
  theme_mode_preference: string;
  profile_id: string;
  profile_name: string;
  role: string | null;
}

interface PermissionRow extends Record<string, unknown> {
  scope: string;
  level: string;
}

interface SessionRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  refresh_token_hash: string;
  expires_at: Date | string;
  revoked_at: Date | string | null;
}

interface CurrentAccountRow extends Record<string, unknown> {
  name: string;
  login_identifier: string;
  theme_mode_preference: string;
}

interface AuditWriteInput {
  executor: DatabaseQueryExecutor;
  userId: string;
  actionType: "LOGIN" | "PASSWORD_CHANGED" | "UPDATE";
  resourceTable: string;
  recordId: string;
  description: string;
  oldData?: Record<string, unknown> | null;
  newData?: Record<string, unknown> | null;
}

function mapAccount(row: AccountRow): AuthAccountRecord {
  return {
    userId: row.user_id,
    loginIdentifier: row.login_identifier,
    passwordStatus: row.password_status === "ACTIVE" ? "ACTIVE" : "PENDING",
    name: row.name,
    email: row.email,
    passwordHash: row.password_hash,
  };
}

function mapSession(row: SessionRow): AuthSessionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    refreshTokenHash: row.refresh_token_hash,
    expiresAt: new Date(row.expires_at),
    revokedAt: row.revoked_at == null ? null : new Date(row.revoked_at),
  };
}

export class AuthRepository implements AuthRepositoryPort {
  constructor(private readonly database: DatabaseConnection) {}

  async findAccountByIdentifier(identifier: string): Promise<AuthAccountRecord | null> {
    // Consulta ao banco de dados para encontrar uma conta administrativa, identifica se o usuário ta logado. Proteção contra SQL Injection é garantida pelo uso de parâmetros na consulta.
    const result = await this.database.query<AccountRow>(
      `SELECT
         aup.user_id::text AS user_id,
         aup.login_identifier,
         aup.password_status::text AS password_status,
         aup.name,
         aaa.email,
         aaa.password_hash
       FROM public.admin_user_profiles AS aup
       LEFT JOIN public.admin_auth_accounts AS aaa ON aaa.user_id = aup.user_id
       WHERE lower(aup.login_identifier) = lower($1)
          OR lower(aaa.email) = lower($1)
       LIMIT 1`,
      [identifier],
    );
    const row = result.rows[0];
    return row ? mapAccount(row) : null;
  }

  async findAccountByUserId(userId: string): Promise<AuthAccountRecord | null> {
    const result = await this.database.query<AccountRow>(
      `SELECT
         aup.user_id::text AS user_id,
         aup.login_identifier,
         aup.password_status::text AS password_status,
         aup.name,
         aaa.email,
         aaa.password_hash
       FROM public.admin_user_profiles AS aup
       LEFT JOIN public.admin_auth_accounts AS aaa ON aaa.user_id = aup.user_id
       WHERE aup.user_id = $1::uuid
       LIMIT 1`,
      [userId],
    );
    const row = result.rows[0];
    return row ? mapAccount(row) : null;
  }

  async getAdminContext(userId: string): Promise<AuthUser | null> {
    const contextResult = await this.database.query<ContextRow>(
      `SELECT
         aup.user_id::text AS user_id,
         aup.name,
         aup.login_identifier,
         aaa.email,
         aup.password_status::text AS password_status,
         aup.theme_mode_preference::text AS theme_mode_preference,
         ap.id::text AS profile_id,
         ap.name AS profile_name,
         ap.system_role::text AS role
       FROM public.admin_user_profiles AS aup
       JOIN public.admin_profiles AS ap ON ap.id = aup.profile_id
       LEFT JOIN public.admin_auth_accounts AS aaa ON aaa.user_id = aup.user_id
       WHERE aup.user_id = $1::uuid
       LIMIT 1`,
      [userId],
    );
    const context = contextResult.rows[0];
    if (!context) return null;

    const permissionResult = await this.database.query<PermissionRow>(
      `SELECT admin_tab::text AS scope, access_level::text AS level
       FROM public.admin_profile_permissions
       WHERE profile_id = $1::uuid
       ORDER BY admin_tab::text`,
      [context.profile_id],
    );

    const permissions: AdminPermission[] = permissionResult.rows.map((row) => ({
      scope: row.scope,
      level: row.level as AdminPermissionLevel,
    }));
    const role =
      context.role === "admin" || context.role === "eventos" || context.role === "mesa"
        ? (context.role as AdminRole)
        : null;

    return {
      id: context.user_id,
      name: context.name,
      loginIdentifier: context.login_identifier,
      email: context.email,
      passwordStatus: context.password_status === "ACTIVE" ? "ACTIVE" : "PENDING",
      themeModePreference:
        context.theme_mode_preference === "light" || context.theme_mode_preference === "dark"
          ? context.theme_mode_preference
          : "auto",
      role,
      profile: { id: context.profile_id, name: context.profile_name },
      permissions,
      canAccessAdminPanel: permissions.some((permission) => permission.level !== "NONE"),
    };
  }

  async updateCurrentAccount(
    userId: string,
    updates: CurrentAccountUpdate,
    passwordHash: string | null,
    currentSessionId: string,
  ): Promise<void> {
    await this.database.transaction(async (executor) => {
      const currentResult = await executor.query<CurrentAccountRow>(
        `SELECT name, login_identifier, theme_mode_preference::text AS theme_mode_preference
         FROM public.admin_user_profiles
         WHERE user_id = $1::uuid
         FOR UPDATE`,
        [userId],
      );
      const current = currentResult.rows[0];
      if (!current) {
        throw new ApiError(404, "ADMIN_USER_NOT_FOUND", "Administrative user was not found.");
      }

      const nextName = updates.name ?? current.name;
      const nextLoginIdentifier = updates.loginIdentifier ?? current.login_identifier;
      const nextThemeModePreference = updates.themeModePreference ?? current.theme_mode_preference;

      if (nextLoginIdentifier.toLowerCase() !== current.login_identifier.toLowerCase()) {
        const duplicateResult = await executor.query(
          `SELECT 1
           FROM public.admin_user_profiles
           WHERE user_id <> $2::uuid AND lower(login_identifier) = lower($1)
           LIMIT 1`,
          [nextLoginIdentifier, userId],
        );
        if (duplicateResult.count > 0) {
          throw new ApiError(409, "LOGIN_IDENTIFIER_TAKEN", "Já existe um usuário com este login.");
        }
      }

      const profileChanged =
        nextName !== current.name ||
        nextLoginIdentifier !== current.login_identifier ||
        nextThemeModePreference !== current.theme_mode_preference;

      if (profileChanged) {
        await executor.query(
          `UPDATE public.admin_user_profiles
           SET name = $2,
               login_identifier = $3,
               theme_mode_preference = $4::public.theme_mode_preference,
               updated_at = now()
           WHERE user_id = $1::uuid`,
          [userId, nextName, nextLoginIdentifier, nextThemeModePreference],
        );
        await this.writeAudit({
          executor,
          userId,
          actionType: "UPDATE",
          resourceTable: "admin_user_profiles",
          recordId: userId,
          description: "Dados da própria conta administrativa atualizados.",
          oldData: {
            name: current.name,
            loginIdentifier: current.login_identifier,
            themeModePreference: current.theme_mode_preference,
          },
          newData: {
            name: nextName,
            loginIdentifier: nextLoginIdentifier,
            themeModePreference: nextThemeModePreference,
          },
        });
      }

      if (passwordHash) {
        const accountUpdate = await executor.query(
          `UPDATE public.admin_auth_accounts
           SET password_hash = $2, password_changed_at = now(), updated_at = now()
           WHERE user_id = $1::uuid`,
          [userId, passwordHash],
        );
        if (accountUpdate.count === 0) {
          throw new ApiError(
            404,
            "ADMIN_AUTH_ACCOUNT_NOT_FOUND",
            "Administrative credentials were not found.",
          );
        }
        await executor.query(
          `UPDATE public.admin_auth_sessions
           SET revoked_at = now()
           WHERE user_id = $1::uuid AND id <> $2::uuid AND revoked_at IS NULL`,
          [userId, currentSessionId],
        );
        await this.writeAudit({
          executor,
          userId,
          actionType: "PASSWORD_CHANGED",
          resourceTable: "admin_auth_accounts",
          recordId: userId,
          description: "Senha administrativa alterada na própria conta.",
        });
      }
    });
  }

  async setupPassword(userId: string, passwordHash: string): Promise<void> {
    await this.database.transaction(async (executor) => {
      await executor.query(
        `INSERT INTO public.admin_auth_accounts (user_id, password_hash, password_changed_at)
         VALUES ($1::uuid, $2, now())
         ON CONFLICT (user_id) DO UPDATE SET
           password_hash = excluded.password_hash,
           password_changed_at = now(),
           updated_at = now()`,
        [userId, passwordHash],
      );
      await executor.query(
        `UPDATE public.admin_user_profiles
         SET password_status = 'ACTIVE'::public.admin_user_password_status, updated_at = now()
         WHERE user_id = $1::uuid`,
        [userId],
      );
      await this.writeAudit({
        executor,
        userId,
        actionType: "PASSWORD_CHANGED",
        resourceTable: "admin_auth_accounts",
        recordId: userId,
        description: "Senha administrativa definida na arquitetura dedicada.",
      });
    });
  }

  async changePassword(
    userId: string,
    passwordHash: string,
    currentSessionId: string,
  ): Promise<void> {
    await this.database.transaction(async (executor) => {
      await executor.query(
        `UPDATE public.admin_auth_accounts
         SET password_hash = $2, password_changed_at = now(), updated_at = now()
         WHERE user_id = $1::uuid`,
        [userId, passwordHash],
      );
      await executor.query(
        `UPDATE public.admin_auth_sessions
         SET revoked_at = now()
         WHERE user_id = $1::uuid AND id <> $2::uuid AND revoked_at IS NULL`,
        [userId, currentSessionId],
      );
      await this.writeAudit({
        executor,
        userId,
        actionType: "PASSWORD_CHANGED",
        resourceTable: "admin_auth_accounts",
        recordId: userId,
        description: "Senha administrativa alterada na arquitetura dedicada.",
      });
    });
  }

  async createSession(
    userId: string,
    refreshTokenHash: string,
    expiresAt: Date,
  ): Promise<AuthSessionRecord> {
    return this.database.transaction(async (executor) => {
      const result = await executor.query<SessionRow>(
        `INSERT INTO public.admin_auth_sessions (user_id, refresh_token_hash, expires_at)
         VALUES ($1::uuid, $2, $3)
         RETURNING id::text, user_id::text, refresh_token_hash, expires_at, revoked_at`,
        [userId, refreshTokenHash, expiresAt],
      );
      const row = result.rows[0];
      if (!row) throw new Error("Failed to persist administrative session.");
      await this.writeAudit({
        executor,
        userId,
        actionType: "LOGIN",
        resourceTable: "admin_auth_sessions",
        recordId: row.id,
        description: "Login administrativo realizado pela laje-api.",
      });
      return mapSession(row);
    });
  }

  async findSessionByRefreshTokenHash(refreshTokenHash: string): Promise<AuthSessionRecord | null> {
    const result = await this.database.query<SessionRow>(
      `SELECT id::text, user_id::text, refresh_token_hash, expires_at, revoked_at
       FROM public.admin_auth_sessions
       WHERE refresh_token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
       LIMIT 1`,
      [refreshTokenHash],
    );
    const row = result.rows[0];
    return row ? mapSession(row) : null;
  }

  async rotateRefreshToken(
    sessionId: string,
    currentRefreshTokenHash: string,
    nextRefreshTokenHash: string,
    nextExpiresAt: Date,
  ): Promise<boolean> {
    const result = await this.database.query(
      `UPDATE public.admin_auth_sessions
       SET refresh_token_hash = $3, expires_at = $4, last_used_at = now()
       WHERE id = $1::uuid
         AND refresh_token_hash = $2
         AND revoked_at IS NULL
         AND expires_at > now()`,
      [sessionId, currentRefreshTokenHash, nextRefreshTokenHash, nextExpiresAt],
    );
    return result.count === 1;
  }

  async isSessionActive(sessionId: string, userId: string): Promise<boolean> {
    const result = await this.database.query(
      `SELECT 1
       FROM public.admin_auth_sessions
       WHERE id = $1::uuid AND user_id = $2::uuid AND revoked_at IS NULL AND expires_at > now()
       LIMIT 1`,
      [sessionId, userId],
    );
    return result.count === 1;
  }

  async revokeSession(sessionId: string, userId: string): Promise<void> {
    await this.database.query(
      `UPDATE public.admin_auth_sessions
       SET revoked_at = COALESCE(revoked_at, now()), last_used_at = now()
       WHERE id = $1::uuid AND user_id = $2::uuid`,
      [sessionId, userId],
    );
  }

  private async writeAudit({
    executor,
    userId,
    actionType,
    resourceTable,
    recordId,
    description,
    oldData = null,
    newData = null,
  }: AuditWriteInput): Promise<void> {
    await executor.query(
      `INSERT INTO public.admin_action_logs (
         actor_user_id, actor_email, actor_name, actor_role, action_type,
         resource_table, record_id, description, old_data, new_data, metadata
       )
       SELECT
         aup.user_id,
         aaa.email,
         aup.name,
         ap.system_role,
         $2::public.admin_action_type,
         $3,
         $4,
         $5,
         $6::jsonb,
         $7::jsonb,
         jsonb_build_object('source', 'laje-api')
       FROM public.admin_user_profiles AS aup
       JOIN public.admin_profiles AS ap ON ap.id = aup.profile_id
       LEFT JOIN public.admin_auth_accounts AS aaa ON aaa.user_id = aup.user_id
       WHERE aup.user_id = $1::uuid`,
      [
        userId,
        actionType,
        resourceTable,
        recordId,
        description,
        oldData ? JSON.stringify(oldData) : null,
        newData ? JSON.stringify(newData) : null,
      ],
    );
  }
}
