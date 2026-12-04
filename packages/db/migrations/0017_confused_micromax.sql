CREATE TABLE "special_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"base_service_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"date" date NOT NULL,
	"start_time" text NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "special_event_distinct_services" CHECK ("special_event"."service_id" <> "special_event"."base_service_id")
);
--> statement-breakpoint
ALTER TABLE "special_event" ADD CONSTRAINT "special_event_restaurant_id_restaurant_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "special_event" ADD CONSTRAINT "special_event_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "special_event" ADD CONSTRAINT "special_event_base_service_id_service_id_fk" FOREIGN KEY ("base_service_id") REFERENCES "public"."service"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "special_event_service_idx" ON "special_event" USING btree ("service_id");--> statement-breakpoint
CREATE UNIQUE INDEX "special_event_restaurant_slug_idx" ON "special_event" USING btree ("restaurant_id","slug");--> statement-breakpoint
CREATE INDEX "special_event_restaurant_date_idx" ON "special_event" USING btree ("restaurant_id","date");