import { ApiError } from "../../common/errors/api-error.js";

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(422, "VALIDATION_ERROR", "Request body must be a JSON object.");
  }
  return value as Record<string, unknown>;
}

function requiredString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ApiError(422, "VALIDATION_ERROR", "One or more fields are invalid.", [
      { field, code: "REQUIRED", message: `${field} is required.` },
    ]);
  }
  return value;
}

export function parseLoginIdentifierBody(value: unknown): { loginIdentifier: string } {
  const body = objectBody(value);
  return { loginIdentifier: requiredString(body, "loginIdentifier").trim().toLowerCase() };
}

export function parseLoginBody(value: unknown): { loginIdentifier: string; password: string } {
  const body = objectBody(value);
  return {
    loginIdentifier: requiredString(body, "loginIdentifier").trim().toLowerCase(),
    password: requiredString(body, "password"),
  };
}

export function parsePasswordSetupBody(value: unknown): {
  loginIdentifier: string;
  newPassword: string;
} {
  const body = objectBody(value);
  return {
    loginIdentifier: requiredString(body, "loginIdentifier").trim().toLowerCase(),
    newPassword: requiredString(body, "newPassword"),
  };
}

export function parsePasswordChangeBody(value: unknown): {
  currentPassword: string;
  newPassword: string;
} {
  const body = objectBody(value);
  return {
    currentPassword: requiredString(body, "currentPassword"),
    newPassword: requiredString(body, "newPassword"),
  };
}

export function parseCurrentAccountUpdateBody(value: unknown): {
  name?: string;
  loginIdentifier?: string;
  themeModePreference?: "auto" | "light" | "dark";
  newPassword?: string;
} {
  const body = objectBody(value);
  const allowedFields = new Set(["name", "loginIdentifier", "themeModePreference", "newPassword"]);
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    throw new ApiError(422, "VALIDATION_ERROR", "One or more fields are invalid.");
  }

  const updates: {
    name?: string;
    loginIdentifier?: string;
    themeModePreference?: "auto" | "light" | "dark";
    newPassword?: string;
  } = {};

  if ("name" in body) updates.name = requiredString(body, "name").trim();
  if ("loginIdentifier" in body) {
    updates.loginIdentifier = requiredString(body, "loginIdentifier").trim().toLowerCase();
  }
  if ("themeModePreference" in body) {
    const themeModePreference = requiredString(body, "themeModePreference").trim().toLowerCase();
    if (
      themeModePreference !== "auto" &&
      themeModePreference !== "light" &&
      themeModePreference !== "dark"
    ) {
      throw new ApiError(422, "VALIDATION_ERROR", "Tema inválido.");
    }
    updates.themeModePreference = themeModePreference;
  }
  if ("newPassword" in body) updates.newPassword = requiredString(body, "newPassword");
  if (Object.keys(updates).length === 0) {
    throw new ApiError(422, "VALIDATION_ERROR", "Informe ao menos um campo da conta.");
  }

  return updates;
}

export function readBearerToken(authorizationHeader: string | undefined): string {
  const header = authorizationHeader ?? "";
  // Linear-time parsing prevents polynomial regex backtracking on malicious headers.
  if (header.slice(0, 6).toLowerCase() !== "bearer" || header[6]?.trim() !== "") {
    throw new ApiError(401, "ACCESS_TOKEN_REQUIRED", "Bearer access token is required.");
  }
  const token = header.slice(7).trim();
  if (!token) {
    throw new ApiError(401, "ACCESS_TOKEN_REQUIRED", "Bearer access token is required.");
  }
  return token;
}

export function readCookie(cookieHeader: string | undefined, name: string): string {
  const cookies = (cookieHeader ?? "").split(";");
  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator < 0) continue;
    const key = cookie.slice(0, separator).trim();
    if (key === name) return decodeURIComponent(cookie.slice(separator + 1).trim());
  }
  return "";
}
