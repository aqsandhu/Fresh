-- ============================================================================
-- Migration 84 — the owner's bell for failed checks and lost audit entries
-- ----------------------------------------------------------------------------
-- The backend tells every super admin when a daily check fails or a staff
-- action could not be recorded, with notification type 'job_failed'. That
-- value was never in the type, so the insert failed and no one was told.
--
-- Idempotent — safe to re-run. Already reflected in database/schema.sql.
-- ============================================================================
ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'job_failed';
