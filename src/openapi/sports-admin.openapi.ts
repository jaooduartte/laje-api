const implemented = "implemented" as const;
const json = (schema: unknown) => ({ "application/json": { schema } });
const bearer = [{ bearerAuth: [] }];

function success(schema: unknown) {
  return {
    description: "Configuração atualizada.",
    content: json({
      type: "object",
      required: ["data"],
      properties: { data: schema },
    }),
  };
}

function error(description: string) {
  return {
    description,
    content: json({ $ref: "#/components/schemas/ApiError" }),
  };
}

const sportId = {
  name: "sportId",
  in: "path",
  required: true,
  schema: { type: "string", format: "uuid" },
};

const championshipSportId = {
  name: "championshipSportId",
  in: "path",
  required: true,
  schema: { type: "string", format: "uuid" },
};

export const sportsAdminTags = [
  {
    name: "Sports administration",
    description: "Configurações administrativas de modalidades e W.O.",
  },
];

export const sportsAdminPaths = {
  "/api/v1/sports/{sportId}/default-match-duration": {
    patch: {
      tags: ["Sports administration"],
      summary: "Atualiza a duração padrão de uma modalidade",
      operationId: "updateSportDefaultMatchDuration",
      "x-implementation-status": implemented,
      security: bearer,
      parameters: [sportId],
      requestBody: {
        required: true,
        content: json({ $ref: "#/components/schemas/SportDefaultMatchDurationUpdate" }),
      },
      responses: {
        "200": success({ $ref: "#/components/schemas/SportDefaultMatchDuration" }),
        "401": error("Sessão inválida."),
        "403": error("Permissão sports:EDIT necessária."),
        "404": error("Modalidade não encontrada."),
        "422": error("Duração inválida."),
      },
    },
  },
  "/api/v1/championship-sports/{championshipSportId}/estimated-start-time": {
    patch: {
      tags: ["Sports administration"],
      summary: "Atualiza a exibição do horário estimado nos cards",
      operationId: "updateChampionshipSportEstimatedStartTime",
      "x-implementation-status": implemented,
      security: bearer,
      parameters: [championshipSportId],
      requestBody: {
        required: true,
        content: json({ $ref: "#/components/schemas/EstimatedStartTimeUpdate" }),
      },
      responses: {
        "200": success({ $ref: "#/components/schemas/EstimatedStartTimeSetting" }),
        "401": error("Sessão inválida."),
        "403": error("Permissão sports:EDIT necessária."),
        "404": error("Modalidade do campeonato não encontrada."),
        "422": error("Payload inválido."),
      },
    },
  },
  "/api/v1/championship-sports/{championshipSportId}/walkover-configuration": {
    patch: {
      tags: ["Sports administration"],
      summary: "Atualiza a configuração de W.O. da modalidade",
      operationId: "updateChampionshipSportWalkoverConfiguration",
      "x-implementation-status": implemented,
      security: bearer,
      parameters: [championshipSportId],
      requestBody: {
        required: true,
        content: json({ $ref: "#/components/schemas/WalkoverConfigurationUpdate" }),
      },
      responses: {
        "200": success({ $ref: "#/components/schemas/WalkoverConfigurationResult" }),
        "401": error("Sessão inválida."),
        "403": error("Permissão sports:EDIT necessária."),
        "404": error("Modalidade do campeonato não encontrada."),
        "409": error("A temporada solicitada não é a temporada atual."),
        "422": error("Pontuação, quantidade de sets ou opções inválidas."),
      },
    },
  },
} as const;

export const sportsAdminSchemas = {
  SportDefaultMatchDurationUpdate: {
    type: "object",
    required: ["defaultMatchDurationMinutes"],
    additionalProperties: false,
    properties: { defaultMatchDurationMinutes: { type: "integer", minimum: 1, maximum: 1440 } },
  },
  SportDefaultMatchDuration: {
    type: "object",
    required: ["id", "name", "defaultMatchDurationMinutes"],
    properties: {
      id: { type: "string", format: "uuid" },
      name: { type: "string" },
      defaultMatchDurationMinutes: { type: "integer", minimum: 1 },
    },
  },
  EstimatedStartTimeUpdate: {
    type: "object",
    required: ["showEstimatedStartTimeOnCards"],
    additionalProperties: false,
    properties: { showEstimatedStartTimeOnCards: { type: "boolean" } },
  },
  EstimatedStartTimeSetting: {
    type: "object",
    required: ["id", "showEstimatedStartTimeOnCards"],
    properties: {
      id: { type: "string", format: "uuid" },
      showEstimatedStartTimeOnCards: { type: "boolean" },
    },
  },
  WalkoverConfigurationUpdate: {
    type: "object",
    required: [
      "seasonYear",
      "walkoverWinnerPoints",
      "walkoverWinnerSetCount",
      "updateFinishedWalkovers",
    ],
    additionalProperties: false,
    properties: {
      seasonYear: { type: "integer", minimum: 2000, maximum: 2100 },
      walkoverWinnerPoints: { type: ["integer", "null"], minimum: 1 },
      walkoverWinnerSetCount: { type: ["integer", "null"], minimum: 1 },
      updateFinishedWalkovers: { type: "boolean" },
    },
  },
  WalkoverConfigurationResult: {
    type: "object",
    required: ["updatedMatchesCount"],
    properties: { updatedMatchesCount: { type: "integer", minimum: 0 } },
  },
} as const;
