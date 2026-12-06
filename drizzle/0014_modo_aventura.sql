-- Modo aventura: perfil de jugador, eventos (XP, logros y misiones) y misiones recogidas.
-- Para Neon: npm run db:migrate (o pegar este SQL en el editor SQL de Neon).
CREATE TABLE "adventure_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"kind" text NOT NULL,
	"ref" text,
	"amount" integer DEFAULT 0 NOT NULL,
	"minutes" integer,
	"xp" integer DEFAULT 0 NOT NULL,
	"day" date NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "adventure_events_amount_check" CHECK ("adventure_events"."amount" >= 0 and ("adventure_events"."minutes" is null or "adventure_events"."minutes" >= 0) and "adventure_events"."xp" >= 0)
);
--> statement-breakpoint
CREATE TABLE "adventure_mission_claims" (
	"user_id" integer NOT NULL,
	"mission" text NOT NULL,
	"period" text NOT NULL,
	"xp" integer NOT NULL,
	"claimed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "adventure_profiles" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"country" text NOT NULL,
	"birth_date" date NOT NULL,
	"title_form" text DEFAULT 'neutro' NOT NULL,
	"applied_title" text,
	"applied_frame" text,
	"applied_background" text,
	"applied_melody" text,
	"guide_seen" boolean DEFAULT false NOT NULL,
	"data_confirmed_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "adventure_profiles_country_check" CHECK ("adventure_profiles"."country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "adventure_profiles_title_form_check" CHECK ("adventure_profiles"."title_form" in ('ella', 'el', 'neutro'))
);
--> statement-breakpoint
ALTER TABLE "adventure_events" ADD CONSTRAINT "adventure_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adventure_mission_claims" ADD CONSTRAINT "adventure_mission_claims_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adventure_profiles" ADD CONSTRAINT "adventure_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "adventure_events_user_kind_idx" ON "adventure_events" USING btree ("user_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "adventure_mission_claims_unique" ON "adventure_mission_claims" USING btree ("user_id","mission","period");