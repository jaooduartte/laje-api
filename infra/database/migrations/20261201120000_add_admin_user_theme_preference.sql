DO $migration_add_admin_user_theme_preference_prerequisites$
BEGIN
  IF to_regclass('public.admin_user_profiles') IS NULL THEN
    RAISE EXCEPTION 'Tabela public.admin_user_profiles não encontrada.';
  END IF;
END;
$migration_add_admin_user_theme_preference_prerequisites$;

DO $migration_add_admin_user_theme_preference_enum$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_type
    WHERE typnamespace = 'public'::regnamespace
      AND typname = 'theme_mode_preference'
  ) THEN
    CREATE TYPE public.theme_mode_preference AS ENUM ('auto', 'light', 'dark');
  END IF;
END;
$migration_add_admin_user_theme_preference_enum$;

ALTER TABLE public.admin_user_profiles
ADD COLUMN IF NOT EXISTS theme_mode_preference public.theme_mode_preference
NOT NULL
DEFAULT 'auto'::public.theme_mode_preference;
