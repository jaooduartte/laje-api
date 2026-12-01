// SOBRE A ARQUITETURA: Arquivo responsável por implementar o controlador de autenticação da API, incluindo a criação e gerenciamento de sessões, atualização de senha e obtenção de informações do usuário autenticado. O controlador utiliza o serviço de autenticação para realizar as operações necessárias e manipula os cookies de refresh token para manter a sessão do usuário.
import type { Request, RequestHandler, Response } from "express";

import type { AuthenticatedRequest } from "./auth.middleware.js";
import {
  parseLoginBody,
  parseLoginIdentifierBody,
  parseCurrentAccountUpdateBody,
  parsePasswordChangeBody,
  parsePasswordSetupBody,
  readCookie,
} from "./auth.schema.js";
import type { AuthService } from "./auth.service.js";

const REFRESH_COOKIE_NAME = "laje_refresh_token";

export class AuthController {
  constructor(private readonly authService: AuthService) {}

  readonly resolveLoginState: RequestHandler = async (request, response, next) => {
    try {
      const { loginIdentifier } = parseLoginIdentifierBody(request.body);
      response
        .status(200)
        .json({ data: await this.authService.resolveLoginState(loginIdentifier) });
    } catch (error) {
      next(error);
    }
  };

  // PRINCIPAL REGRA: Onde o backend autentica o usuário administrativo, verificando as credenciais fornecidas e criando uma sessão persistida no banco de dados. Se as credenciais forem inválidas ou a conta não estiver ativa, uma exceção é lançada. Se a autenticação for bem-sucedida, um token de acesso e um token de refresh são gerados e retornados.
  readonly createSession: RequestHandler = async (request, response, next) => {
    try {
      const { loginIdentifier, password } = parseLoginBody(request.body);
      const result = await this.authService.createSession(loginIdentifier, password);
      this.writeRefreshCookie(response, result.refreshToken);
      response.status(200).json({ data: result.payload });
    } catch (error) {
      next(error);
    }
  };

  readonly setupPassword: RequestHandler = async (request, response, next) => {
    try {
      const { loginIdentifier, newPassword } = parsePasswordSetupBody(request.body);
      const result = await this.authService.setupPassword(loginIdentifier, newPassword);
      this.writeRefreshCookie(response, result.refreshToken);
      response.status(200).json({ data: result.payload });
    } catch (error) {
      next(error);
    }
  };

  readonly refreshSession: RequestHandler = async (request, response, next) => {
    try {
      const storedToken = readCookie(request.header("cookie"), REFRESH_COOKIE_NAME);
      const refreshToken = storedToken
        ? this.authService.decryptRefreshTokenFromCookie(storedToken)
        : "";
      const result = await this.authService.refreshSession(refreshToken);
      this.writeRefreshCookie(response, result.refreshToken);
      response.status(200).json({ data: result.payload });
    } catch (error) {
      next(error);
    }
  };

  readonly deleteSession: RequestHandler = async (request, response, next) => {
    try {
      const principal = this.requirePrincipal(request);
      await this.authService.revokeSession(principal);
      this.clearRefreshCookie(response);
      response.status(204).end();
    } catch (error) {
      next(error);
    }
  };

  readonly getMe: RequestHandler = (request, response, next) => {
    try {
      response.status(200).json({ data: this.requirePrincipal(request).user });
    } catch (error) {
      next(error);
    }
  };

  readonly updateCurrentAccount: RequestHandler = async (request, response, next) => {
    try {
      const principal = this.requirePrincipal(request);
      const updates = parseCurrentAccountUpdateBody(request.body);
      response
        .status(200)
        .json({ data: await this.authService.updateCurrentAccount(principal, updates) });
    } catch (error) {
      next(error);
    }
  };

  readonly changePassword: RequestHandler = async (request, response, next) => {
    try {
      const principal = this.requirePrincipal(request);
      const { currentPassword, newPassword } = parsePasswordChangeBody(request.body);
      await this.authService.changePassword(principal, currentPassword, newPassword);
      response.status(204).end();
    } catch (error) {
      next(error);
    }
  };

  private requirePrincipal(request: Request) {
    const principal = (request as AuthenticatedRequest).authPrincipal;
    if (!principal) throw new Error("Authentication middleware did not provide a principal.");
    return principal;
  }

  private writeRefreshCookie(response: Response, token: string): void {
    const config = this.authService.getRefreshCookieConfig();
    response.cookie(REFRESH_COOKIE_NAME, this.authService.encryptRefreshTokenForCookie(token), {
      httpOnly: true,
      secure: config.secure,
      sameSite: config.secure ? "none" : "lax",
      path: "/api/v1/auth",
      maxAge: config.maxAgeMs,
    });
  }

  private clearRefreshCookie(response: Response): void {
    const config = this.authService.getRefreshCookieConfig();
    response.clearCookie(REFRESH_COOKIE_NAME, {
      httpOnly: true,
      secure: config.secure,
      sameSite: config.secure ? "none" : "lax",
      path: "/api/v1/auth",
    });
  }
}
