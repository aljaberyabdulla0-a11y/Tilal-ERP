-- ============================================================
-- OPTIONAL. NOT APPLIED. Make the meta-leads-retry run frequent enough for the 1- and 5-minute steps.
--
-- Why: the retry delays in meta-leads are 1, 5, 15, 30, 60, 120, 240, 480 minutes. The run that executes
-- them (cron 'meta-leads-retry', sql/218) fires every 15 minutes: 7,22,37,52. So a «1 minute» retry
-- actually happens at the next run (≤ 15 minutes). This is still correct; only the early steps are slower.
-- Note: a lead that arrives through the webhook is processed immediately anyway. The schedule only
-- applies to failures.
--
-- Effect: the edge function is invoked every minute (1,440 per day instead of 96). Each run with nothing due
-- costs 3 indexed reads: settings, the pending queue (crm_lead_intake_queue_idx), and active integrations.
-- The form sweep stays at most once per hour per integration (lead_sweep_at). This is not a schema change
-- and touches no data. It changes only the job's schedule.
--
-- Also optional: give the schedule its full 8 steps (the default is 1 + 8 = 9 attempts; production is 6).
-- This same setting is used by the database (scan_lead_intake / intake_lead) for every lead source:
--   update public.crm_settings set value = '9' where key = 'lead_intake_max_attempts';
--   rollback: update public.crm_settings set value = '6' where key = 'lead_intake_max_attempts';
--
-- Apply only AFTER deploying the new meta-leads; with the old one, each call returns 401.
-- ============================================================

-- Apply
select cron.alter_job(
  job_id   := (select jobid from cron.job where jobname = 'meta-leads-retry'),
  schedule := '* * * * *'
);

-- Check
select jobname, schedule, active from cron.job where jobname = 'meta-leads-retry';

-- Rollback (back to the 218 schedule)
-- select cron.alter_job(
--   job_id   := (select jobid from cron.job where jobname = 'meta-leads-retry'),
--   schedule := '7,22,37,52 * * * *'
-- );
