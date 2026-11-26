// SOBRE A ARQUITETURA: Arquivo responsável por realizar verificações intermediárias de autenticação e autorização para rotas da API, incluindo a validação de tokens de acesso, verificação de permissões e injeção de informações do usuário autenticado nas requisições. O middleware utiliza o serviço de autenticação para validar tokens JWT e garantir que apenas usuários autorizados possam acessar recursos protegidos.
import type { NextFunction, Request, RequestHandler, Response } from "express";

import { ApiError } from "../../common/errors/api-error.js";
import type { AuthService } from "./auth.service.js";
import { readBearerToken } from "./auth.schema.js";
import type { AuthPrincipal } from "./auth.types.js";

export interface AuthenticatedRequest extends Request {
  authPrincipal?: AuthPrincipal;
}

// PRINCIPAL REGRA: Onde o backend valida o token de acesso JWT fornecido na requisição, decodifica as informações do usuário autenticado e injeta essas informações no objeto de requisição para uso em rotas protegidas. Se o token for inválido ou expirado, uma exceção é lançada, impedindo o acesso ao recurso protegido.
export function createRequireAuthentication(authService: AuthService): RequestHandler {
  return async (request: Request, _response: Response, next: NextFunction) => {
    try {
      const principal = await authService.authenticateAccessToken(
        readBearerToken(request.header("authorization")),
      );
      (request as AuthenticatedRequest).authPrincipal = principal;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requirePermission(scope: string, requiredLevel: "VIEW" | "EDIT"): RequestHandler {
  return (request: Request, _response: Response, next: NextFunction) => {
    const principal = (request as AuthenticatedRequest).authPrincipal;
    if (!principal) {
      next(new ApiError(401, "ACCESS_TOKEN_REQUIRED", "Authentication is required."));
      return;
    }

    const permission = principal.user.permissions.find((item) => item.scope === scope);
    const allowed =
      requiredLevel === "EDIT"
        ? permission?.level === "EDIT"
        : permission?.level === "VIEW" || permission?.level === "EDIT";
    if (!allowed) {
      next(new ApiError(403, "PERMISSION_DENIED", "Administrative permission is insufficient."));
      return;
    }
    next();
  };
}
