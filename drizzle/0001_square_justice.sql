ALTER TABLE "bookings" ADD COLUMN "terms" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "moved_late" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "commission_on_repairs" boolean;