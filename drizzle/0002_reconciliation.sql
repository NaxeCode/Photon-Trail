DO $$ BEGIN
 CREATE TYPE "public"."match_status" AS ENUM('confirmed', 'needs_review', 'unmatched');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "match_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" uuid NOT NULL,
	"matchId" uuid NOT NULL,
	"receiptId" uuid NOT NULL,
	"transactionId" uuid,
	"version" integer NOT NULL,
	"eventType" text NOT NULL,
	"actor" text NOT NULL,
	"previousStatus" "match_status",
	"newStatus" "match_status" NOT NULL,
	"reason" text NOT NULL,
	"metadataJson" jsonb,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "match_events_revision" UNIQUE("matchId","version")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" uuid NOT NULL,
	"receiptId" uuid NOT NULL,
	"transactionId" uuid,
	"status" "match_status" NOT NULL,
	"reason" text NOT NULL,
	"reopenReason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "matches_active_pair" CHECK ("status" = 'unmatched' OR "transactionId" IS NOT NULL),
	CONSTRAINT "matches_review_reason" CHECK (("status" = 'needs_review') = ("reopenReason" IS NOT NULL)),
	CONSTRAINT "matches_positive_version" CHECK ("version" > 0),
	CONSTRAINT "matches_owner" UNIQUE("userId","id","receiptId")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" uuid NOT NULL,
	"plaidItemId" text,
	"accountId" text,
	"sourceImportFingerprint" text NOT NULL,
	"sourceRowNumber" integer NOT NULL,
	"merchant" text NOT NULL,
	"occurredOn" date NOT NULL,
	"amountCents" bigint NOT NULL,
	"currency" text NOT NULL,
	"memo" text,
	"referenceCode" text NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipts_source" CHECK ("sourceRowNumber" > 0 AND "sourceImportFingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "receipts_merchant" CHECK (length(trim("merchant")) > 0),
	CONSTRAINT "receipts_currency" CHECK ("currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "receipts_amount" CHECK ("amountCents" BETWEEN -99999999999999 AND 99999999999999),
	CONSTRAINT "receipts_owner" UNIQUE("userId","id"),
	CONSTRAINT "receipts_source_row" UNIQUE("userId","sourceImportFingerprint","sourceRowNumber")
);
--> statement-breakpoint
DROP INDEX IF EXISTS "plaidItems_user_idx";--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "accountId" text;--> statement-breakpoint
ALTER TABLE "plaidItems" ADD CONSTRAINT "plaidItems_owner" UNIQUE("userId","id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_owner" UNIQUE("userId","id");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "match_events" ADD CONSTRAINT "match_events_owned_match" FOREIGN KEY ("userId","matchId","receiptId") REFERENCES "public"."matches"("userId","id","receiptId") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "match_events" ADD CONSTRAINT "match_events_owned_transaction" FOREIGN KEY ("userId","transactionId") REFERENCES "public"."transactions"("userId","id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "matches" ADD CONSTRAINT "matches_owned_receipt" FOREIGN KEY ("userId","receiptId") REFERENCES "public"."receipts"("userId","id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "matches" ADD CONSTRAINT "matches_owned_transaction" FOREIGN KEY ("userId","transactionId") REFERENCES "public"."transactions"("userId","id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "receipts" ADD CONSTRAINT "receipts_userId_users_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "receipts" ADD CONSTRAINT "receipts_owned_item" FOREIGN KEY ("userId","plaidItemId") REFERENCES "public"."plaidItems"("userId","id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "match_events_timeline" ON "match_events" USING btree ("userId","createdAt");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "matches_active_receipt" ON "matches" USING btree ("receiptId") WHERE status in ('confirmed', 'needs_review');--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "matches_active_transaction" ON "matches" USING btree ("transactionId") WHERE status in ('confirmed', 'needs_review');--> statement-breakpoint
CREATE FUNCTION prevent_match_event_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Match events are immutable' USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER match_events_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "match_events"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_match_event_changes();