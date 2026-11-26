import { databaseConfig } from "../config/database.config.js";
import { DatabaseClient } from "./client.js";
import { createPostgresAdapter } from "./postgres-adapter.js";

// Inicializa o adaptador do banco de dados PostgreSQL com as configurações fornecidas e cria uma instância do DatabaseClient para gerenciar as operações de banco de dados.
const adapter = createPostgresAdapter({
  url: databaseConfig.url,
  maxConnections: databaseConfig.maxConnections,
  idleTimeoutSeconds: databaseConfig.idleTimeoutSeconds,
  connectTimeoutSeconds: databaseConfig.connectTimeoutSeconds,
  shutdownTimeoutSeconds: databaseConfig.shutdownTimeoutSeconds,
});

export const database = new DatabaseClient(adapter);

export { BaseRepository } from "./repository.js";
export type {
  DatabaseConnection,
  DatabaseParameter,
  DatabaseQueryExecutor,
  DatabaseQueryResult,
  DatabaseRow,
} from "./types.js";
