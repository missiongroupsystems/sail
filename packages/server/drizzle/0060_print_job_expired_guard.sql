-- Hand-written: a queued job too old to print is marked expired (expireOldJobs), and stays so.
-- Job lifecycle guard: queued → claimed → printed | failed; queued | failed → rerouted; claimed → queued (stale re-queue);
-- queued → expired.
CREATE OR REPLACE FUNCTION sail.print_job_transition_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, sail AS $$
BEGIN
  IF OLD.status = NEW.status THEN RETURN NEW; END IF;
  IF (OLD.status = 'queued' AND NEW.status IN ('claimed','rerouted','failed','expired'))
     OR (OLD.status = 'claimed' AND NEW.status IN ('printed','failed','queued','rerouted'))
     OR (OLD.status = 'failed' AND NEW.status IN ('rerouted','queued')) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'print_job_transition: % -> % is not allowed', OLD.status, NEW.status USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
-- Print health counts expired jobs on their own, so the view carries when a job expired.
CREATE OR REPLACE VIEW report_print_jobs WITH (security_invoker = true) AS
SELECT j.merchant_id, j.outlet_id, j.printer_id, pr.name AS printer_name, j.claimed_by AS relay_id, j.kind, j.status, j.attempts, j.order_id,
       j.created_at, j.claimed_at, j.printed_at, j.failed_at, j.last_error, (j.reprint_of IS NOT NULL) AS is_reprint, (j.rerouted_from IS NOT NULL) AS is_rerouted,
       (j.created_at::date) AS created_date,
       EXTRACT(EPOCH FROM (j.printed_at - j.created_at)) AS seconds_to_print,
       j.expired_at
FROM print_jobs j
LEFT JOIN printers pr ON pr.id = j.printer_id;
