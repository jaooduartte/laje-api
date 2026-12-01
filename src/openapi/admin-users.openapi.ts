const error = (description: string) => ({
  description,
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/ApiError" } },
  },
});

export const adminUsersTags = [
  {
    name: "Administration",
    description: "Gestão de usuários administrativos e permissões do painel.",
  },
] as const;

export const adminUsersPaths = {
  "/api/v1/admin-runtime/users": {
    delete: {
      tags: ["Administration"],
      summary: "Exclui usuários administrativos",
      description:
        "Requer autenticação e permissão EDIT na aba Usuários. Ignora o usuário autenticado. A exclusão remove as credenciais e sessões associadas e registra auditoria.",
      operationId: "deleteAdminUsers",
      "x-implementation-status": "implemented",
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/AdminUserDeletionRequest" },
          },
        },
      },
      responses: {
        "200": {
          description: "Usuários administrativos excluídos.",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["data"],
                additionalProperties: false,
                properties: { data: { $ref: "#/components/schemas/AdminUserDeletionResult" } },
              },
            },
          },
        },
        "401": error("Autenticação obrigatória."),
        "403": error("Permissão de edição de usuários insuficiente."),
        "422": error("Payload inválido."),
      },
    },
    post: {
      tags: ["Administration"],
      summary: "Cria um usuário administrativo",
      description:
        "Requer autenticação e permissão EDIT na aba Usuários. O usuário será criado com senha pendente para definir a senha no primeiro acesso.",
      operationId: "createAdminUser",
      "x-implementation-status": "implemented",
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/AdminUserCreateRequest" },
          },
        },
      },
      responses: {
        "201": {
          description: "Usuário administrativo criado.",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["data"],
                additionalProperties: false,
                properties: { data: { $ref: "#/components/schemas/AdminUserCreateResult" } },
              },
            },
          },
        },
        "401": error("Autenticação obrigatória."),
        "403": error("Permissão de edição de usuários insuficiente."),
        "404": error("Perfil administrativo não encontrado."),
        "409": error("Já existe um usuário com este login."),
        "422": error("Payload inválido."),
      },
    },
  },
  "/api/v1/admin-runtime/users/{userId}": {
    patch: {
      tags: ["Administration"],
      summary: "Atualiza dados de um usuário administrativo",
      description:
        "Requer autenticação e permissão EDIT na aba Usuários. Atualiza nome, perfil de acesso e senha em uma transação e registra auditoria.",
      operationId: "updateAdminUser",
      "x-implementation-status": "implemented",
      security: [{ bearerAuth: [] }],
      parameters: [
        {
          name: "userId",
          in: "path",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/AdminUserUpdateRequest" },
          },
        },
      },
      responses: {
        "200": {
          description: "Dados atualizados.",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["data"],
                additionalProperties: false,
                properties: { data: { $ref: "#/components/schemas/AdminUserUpdateResult" } },
              },
            },
          },
        },
        "401": error("Autenticação obrigatória."),
        "403": error("Permissão de edição de usuários insuficiente."),
        "404": error("Usuário ou perfil administrativo não encontrado."),
        "422": error("Payload inválido."),
      },
    },
  },
  "/api/v1/admin-runtime/users/password-setup/reset": {
    post: {
      tags: ["Administration"],
      summary: "Redefine senhas para o próximo acesso",
      description:
        "Requer autenticação e permissão EDIT na aba Usuários. Marca as contas selecionadas como pendentes, remove hashes de senha, revoga sessões ativas, ignora o usuário autenticado e registra auditoria.",
      operationId: "resetAdminUsersPasswordSetup",
      "x-implementation-status": "implemented",
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/AdminUsersPasswordSetupResetRequest" },
          },
        },
      },
      responses: {
        "200": {
          description: "Contas marcadas para definir nova senha no próximo acesso.",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["data"],
                additionalProperties: false,
                properties: {
                  data: { $ref: "#/components/schemas/AdminUsersPasswordSetupResetResult" },
                },
              },
            },
          },
        },
        "401": error("Autenticação obrigatória."),
        "403": error("Permissão de edição de usuários insuficiente."),
        "422": error("Payload inválido."),
      },
    },
  },
} as const;

export const adminUsersSchemas = {
  AdminUserCreateRequest: {
    type: "object",
    required: ["name", "loginIdentifier", "profileId"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 3, maxLength: 255 },
      loginIdentifier: { type: "string", minLength: 1, maxLength: 255 },
      profileId: { type: "string", format: "uuid" },
    },
  },
  AdminUserCreateResult: {
    type: "object",
    required: ["userId"],
    additionalProperties: false,
    properties: { userId: { type: "string", format: "uuid" } },
  },
  AdminUserDeletionRequest: {
    type: "object",
    required: ["targetUserIds"],
    additionalProperties: false,
    properties: {
      targetUserIds: {
        type: "array",
        items: { type: "string", format: "uuid" },
      },
    },
  },
  AdminUserDeletionResult: {
    type: "object",
    required: ["deletedCount"],
    additionalProperties: false,
    properties: { deletedCount: { type: "integer", minimum: 0 } },
  },
  AdminUserUpdateRequest: {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      name: { type: "string", minLength: 3, maxLength: 255 },
      profileId: { type: "string", format: "uuid" },
      newPassword: { type: "string", minLength: 8, maxLength: 128 },
    },
  },
  AdminUserUpdateResult: {
    type: "object",
    required: ["updated"],
    additionalProperties: false,
    properties: { updated: { type: "boolean" } },
  },
  AdminUsersPasswordSetupResetRequest: {
    type: "object",
    required: ["targetUserIds"],
    additionalProperties: false,
    properties: {
      targetUserIds: {
        type: "array",
        items: { type: "string", format: "uuid" },
      },
    },
  },
  AdminUsersPasswordSetupResetResult: {
    type: "object",
    required: ["resetCount"],
    additionalProperties: false,
    properties: { resetCount: { type: "integer", minimum: 0 } },
  },
} as const;
