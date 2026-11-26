import { environment } from "./environment.js";
import { createRedactedConfig } from "./redacted-config.js";

//Centraliza as configurações do banco de dados, incluindo a URL e os parâmetros de conexão, garantindo que informações sensíveis sejam protegidas.
export const databaseConfig = createRedactedConfig(
  {
    url: environment.databaseUrl,
    maxConnections: environment.databasePoolMax,
    idleTimeoutSeconds: environment.databaseIdleTimeoutSeconds,
    connectTimeoutSeconds: environment.databaseConnectTimeoutSeconds,
    shutdownTimeoutSeconds: environment.databaseShutdownTimeoutSeconds,
  },
  ["url"] as const,
);
