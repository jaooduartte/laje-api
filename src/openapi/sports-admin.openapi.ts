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

const sportsAdminUpdatePath = (
  summary: string,
  operationId: string,
  parameter: typeof sportId | typeof championshipSportId,
  requestSchema: string,
  resultSchema: string,
  notFoundDescription: string,
  validationDescription: string,
  conflictDescription?: string,
) => ({
  patch: {
    tags: ["Sports administration"],
    summary,
    operationId,
    "x-implementation-status": implemented,
    security: bearer,
    parameters: [parameter],
    requestBody: {
      required: true,
      content: json({ $ref: `#/components/schemas/${requestSchema}` }),
    },
    responses: {
      "200": success({ $ref: `#/components/schemas/${resultSchema}` }),
      "401": error("Sessão inválida."),
      "403": error("Permissão sports:EDIT necessária."),
      "404": error(notFoundDescription),
      ...(conflictDescription ? { "409": error(conflictDescription) } : {}),
      "422": error(validationDescription),
    },
  },
});

export const sportsAdminTags = [
  {
    name: "Sports administration",
    description: "Configurações administrativas de modalidades e W.O.",
  },
];

export const sportsAdminPaths = {
  "/api/v1/sports/{sportId}/default-match-duration": sportsAdminUpdatePath(
    "Atualiza a duração padrão de uma modalidade",
    "updateSportDefaultMatchDuration",
    sportId,
    "SportDefaultMatchDurationUpdate",
    "SportDefaultMatchDuration",
    "Modalidade não encontrada.",
    "Duração inválida.",
  ),
  "/api/v1/championship-sports/{championshipSportId}/estimated-start-time": sportsAdminUpdatePath(
    "Atualiza a exibição do horário estimado nos cards",
    "updateChampionshipSportEstimatedStartTime",
    championshipSportId,
    "EstimatedStartTimeUpdate",
    "EstimatedStartTimeSetting",
    "Modalidade do campeonato não encontrada.",
    "Payload inválido.",
  ),
  "/api/v1/championship-sports/{championshipSportId}/walkover-configuration": sportsAdminUpdatePath(
    "Atualiza a configuração de W.O. da modalidade",
    "updateChampionshipSportWalkoverConfiguration",
    championshipSportId,
    "WalkoverConfigurationUpdate",
    "WalkoverConfigurationResult",
    "Modalidade do campeonato não encontrada.",
    "Pontuação, quantidade de sets ou opções inválidas.",
    "A temporada solicitada não é a temporada atual.",
  ),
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
