// SOBRE A ARQUITETURA: Arquivo responsável por definir as rotas de autenticação da API, incluindo login, criação de sessão, atualização de senha e obtenção de informações do usuário autenticado. As rotas são protegidas por limites de taxa para evitar abuso e ataques de força bruta, e algumas rotas exigem autenticação para acesso.
import { Router } from "express";

import { rateLimit } from "express-rate-limit";

import { createPostgresRateLimitOptions } from "../../common/middlewares/rate-limit.middleware.js";
import { AuthController } from "./auth.controller.js";
import { createRequireAuthentication } from "./auth.middleware.js";
import type { AuthService } from "./auth.service.js";

export function createAuthRouter(authService: AuthService): Router {
  const router = Router();
  const controller = new AuthController(authService);
  const requireAuthentication = createRequireAuthentication(authService);

  router.post(
    "/login-state",
    rateLimit(
      createPostgresRateLimitOptions({ scope: "login-state", maxRequests: 30, windowSeconds: 60 }),
    ),
    controller.resolveLoginState,
  );
  router.post(
    "/password-setup",
    rateLimit(
      createPostgresRateLimitOptions({
        scope: "password-setup",
        maxRequests: 4,
        windowSeconds: 60,
      }),
    ),
    controller.setupPassword,
  );
  // Uso do Rate Limit para limitar o número de tentativas de login e proteger contra ataques de força bruta. O limite é definido para 8 requisições por minuto para a rota de criação de sessão e 20 requisições por minuto para a rota de atualização de sessão.
  router.post(
    "/sessions",
    rateLimit(
      createPostgresRateLimitOptions({ scope: "sessions", maxRequests: 8, windowSeconds: 60 }),
    ),
    controller.createSession,
  );
  router.post(
    "/sessions/refresh",
    rateLimit(
      createPostgresRateLimitOptions({ scope: "refresh", maxRequests: 20, windowSeconds: 60 }),
    ),
    controller.refreshSession,
  );
  router.delete(
    "/sessions/current",
    rateLimit(
      createPostgresRateLimitOptions({
        scope: "session-revoke",
        maxRequests: 20,
        windowSeconds: 60,
      }),
    ),
    requireAuthentication,
    controller.deleteSession,
  );
  router.get(
    "/me",
    rateLimit(
      createPostgresRateLimitOptions({
        scope: "account-profile",
        maxRequests: 60,
        windowSeconds: 60,
      }),
    ),
    requireAuthentication,
    controller.getMe,
  );
  router.patch(
    "/me",
    rateLimit(
      createPostgresRateLimitOptions({
        scope: "account-update",
        maxRequests: 10,
        windowSeconds: 60,
      }),
    ),
    requireAuthentication,
    controller.updateCurrentAccount,
  );
  router.patch(
    "/password",
    rateLimit(
      createPostgresRateLimitOptions({
        scope: "password-change",
        maxRequests: 5,
        windowSeconds: 300,
      }),
    ),
    requireAuthentication,
    controller.changePassword,
  );

  return router;
}
