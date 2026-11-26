import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { database } from "../database/index.js";
import type { DatabaseQueryExecutor } from "../database/types.js";
import { splitSqlStatements } from "./sql-script.js";

const MIGRATIONS = [
  "20261007160300_drop_obsolete_public_preview_jobs.sql",
  "20261007160400_port_exact_preview_public_helpers.sql",
  "20261007160500_port_exact_preview_schema.sql",
  "20261007160600_port_exact_preview_functions_a_o.sql",
  "20261007160700_port_exact_preview_functions_p_r.sql",
  "20261007160800_port_exact_preview_functions_s_z.sql",
  "20261007160900_port_exact_preview_triggers.sql",
  "20261007161000_port_exact_preview_api_functions.sql",
  "20261013221800_port_realtime_read_rpc_dependencies.sql",
  "20261015030000_create_api_rate_limit_windows.sql",
  "20261024180000_restore_match_finish_guards.sql",
  "20261024183000_restore_scheduling_invariants.sql",
  "20261024193000_port_knockout_v8_hydration.sql",
  "20261024195000_port_manual_relocation_and_logistics.sql",
  "20261024200000_port_day_reorganization.sql",
  "20261024201000_port_operational_intervals_and_knockout_adjustments.sql",
  "20261024202000_port_tie_breaks_and_admin_config.sql",
  "20261024202500_port_group_stage_standings_prerequisites.sql",
  "20261024203000_port_group_stage_standings.sql",
  "20261024204000_aws_admin_auth_adapter.sql",
  "20261024205000_port_court_preference_writes.sql",
  "20261024213000_port_championship_review_reconfiguration.sql",
  "20261104150000_fix_exact_preview_job_event_id_sequence.sql",
  "20261104170000_fix_bracket_court_preference_sync_helper.sql",
  "20261104180000_add_championship_sport_estimated_start_time_setting.sql",
  "20261105004000_fix_bracket_qualification_pool_ranking_recursion.sql",
  "20261105012000_fix_knockout_match_queue_position_conflicts.sql",
  "20261106220454_reset_current_championship_season_to_planning.sql",
  "20261107164222_harden_championship_status_transition_search_path.sql",
  "20261126120000_port_bracket_location_template_catalog.sql",
] as const;

const MIGRATION_SCHEMA = "laje_api_internal";
const MIGRATION_TABLE = "operational_migrations";

async function ensureMigrationRegistry(): Promise<void> {
  await database.query(`CREATE SCHEMA IF NOT EXISTS ${MIGRATION_SCHEMA}`);
  await database.query(
    `CREATE TABLE IF NOT EXISTS ${MIGRATION_SCHEMA}.${MIGRATION_TABLE} (
       migration_name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`,
  );
}

async function isApplied(migration: string): Promise<boolean> {
  const result = await database.query(
    `SELECT 1
       FROM ${MIGRATION_SCHEMA}.${MIGRATION_TABLE}
       WHERE migration_name = $1
       LIMIT 1`,
    [migration],
  );
  return result.rows.length > 0;
}

async function applyMigration(migration: string, statements: string[]): Promise<void> {
  await database.transaction(async (executor: DatabaseQueryExecutor) => {
    for (const statement of statements) {
      await executor.query(statement);
    }
    await executor.query(
      `INSERT INTO ${MIGRATION_SCHEMA}.${MIGRATION_TABLE} (migration_name)
       VALUES ($1)`,
      [migration],
    );
  });
}

async function main(): Promise<void> {
  await database.checkConnection();
  await ensureMigrationRegistry();

  for (const migration of MIGRATIONS) {
    if (await isApplied(migration)) {
      console.log(`Skipping already applied operational migration ${migration}`);
      continue;
    }

    const path = resolve(process.cwd(), "infra", "database", "migrations", migration);
    const script = await readFile(path, "utf8");
    const statements = splitSqlStatements(script);

    console.log(`Applying operational migration ${migration} (${statements.length} statement(s))`);
    await applyMigration(migration, statements);
  }

  await database.close();
}

void main().catch(async (error: unknown) => {
  console.error("Operational migration failed.", error);
  try {
    await database.close();
  } catch {
    // The original migration error is authoritative.
  }
  process.exitCode = 1;
});
