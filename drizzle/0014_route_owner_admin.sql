-- Propiedad real de rutas (FK a users), usuario sistema id=1 («Predeterminado») y flag is_admin en users.
-- Para Neon: ejecutar npm run db:migrate (revisar antes rutas con origen = 'Usuario').
ALTER TABLE "users" ADD COLUMN "is_admin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
INSERT INTO "users" ("id", "name", "email", "is_teacher", "is_admin")
VALUES (1, 'Predeterminado', 'predeterminado@system.local', false, false)
ON CONFLICT DO NOTHING;--> statement-breakpoint
SELECT setval(pg_get_serial_sequence('users', 'id'), GREATEST((SELECT COALESCE(MAX(id), 1) FROM "users"), 1), true);--> statement-breakpoint
UPDATE "routes" SET "user_id" = 1 WHERE "user_id" IS NULL OR "user_id" NOT IN (SELECT "id" FROM "users");--> statement-breakpoint
ALTER TABLE "routes" ADD CONSTRAINT "routes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routes_user_idx" ON "routes" USING btree ("user_id");
