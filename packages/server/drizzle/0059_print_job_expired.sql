ALTER TYPE "public"."print_job_status" ADD VALUE 'expired';--> statement-breakpoint
ALTER TABLE "print_jobs" ADD COLUMN "expired_at" timestamp with time zone;