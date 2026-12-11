CREATE TABLE "user_favorites" (
	"user_id" integer NOT NULL,
	"kind" text NOT NULL,
	"item_key" text NOT NULL,
	"title" text NOT NULL,
	"subtitle" text,
	"image_url" text,
	"species_id" integer,
	"scientific_name" text,
	"group_slug" text,
	"route_id" integer,
	"latitude" double precision,
	"longitude" double precision,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_favorites_pk" PRIMARY KEY("user_id","kind","item_key"),
	CONSTRAINT "user_favorites_kind_check" CHECK ("user_favorites"."kind" in ('plant', 'place', 'route')),
	CONSTRAINT "user_favorites_text_check" CHECK (length(trim("user_favorites"."item_key")) > 0 and length(trim("user_favorites"."title")) > 0)
);
--> statement-breakpoint
CREATE TABLE "user_history" (
	"user_id" integer NOT NULL,
	"kind" text NOT NULL,
	"item_key" text NOT NULL,
	"title" text NOT NULL,
	"subtitle" text,
	"image_url" text,
	"species_id" integer,
	"scientific_name" text,
	"group_slug" text,
	"route_id" integer,
	"latitude" double precision,
	"longitude" double precision,
	"interaction" text NOT NULL,
	"context" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_history_pk" PRIMARY KEY("user_id","kind","item_key"),
	CONSTRAINT "user_history_kind_check" CHECK ("user_history"."kind" in ('plant', 'place', 'route')),
	CONSTRAINT "user_history_interaction_check" CHECK ("user_history"."interaction" in ('searched', 'identified', 'visited')),
	CONSTRAINT "user_history_text_check" CHECK (length(trim("user_history"."item_key")) > 0 and length(trim("user_history"."title")) > 0)
);
--> statement-breakpoint
ALTER TABLE "user_favorites" ADD CONSTRAINT "user_favorites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_history" ADD CONSTRAINT "user_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_favorites_user_saved_idx" ON "user_favorites" USING btree ("user_id","saved_at");--> statement-breakpoint
CREATE INDEX "user_history_user_updated_idx" ON "user_history" USING btree ("user_id","updated_at");