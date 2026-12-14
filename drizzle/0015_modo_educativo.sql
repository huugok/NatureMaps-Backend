-- Modo educativo (NM-31): rutas activas, paradas pedagógicas, cuestionarios, progreso y calificaciones.
ALTER TABLE "classes" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "classes" ADD COLUMN "active_route_id" integer;--> statement-breakpoint
ALTER TABLE "classes" ADD COLUMN "pedagogical_notes" text;--> statement-breakpoint
ALTER TABLE "classes" ADD COLUMN "pedagogical_stops" jsonb;--> statement-breakpoint
ALTER TABLE "classes" ADD COLUMN "updated_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "classes" ADD CONSTRAINT "classes_status_check" CHECK ("classes"."status" in ('active', 'archived'));--> statement-breakpoint
ALTER TABLE "classes" ADD CONSTRAINT "classes_active_route_id_routes_id_fk" FOREIGN KEY ("active_route_id") REFERENCES "public"."routes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "classes" ADD CONSTRAINT "classes_pedagogical_stops_check" CHECK ("classes"."pedagogical_stops" is null or jsonb_typeof("classes"."pedagogical_stops") = 'array');--> statement-breakpoint
CREATE INDEX "classes_active_route_idx" ON "classes" USING btree ("active_route_id");--> statement-breakpoint
CREATE TABLE "class_quizzes" (
	"id" serial PRIMARY KEY NOT NULL,
	"class_id" integer NOT NULL,
	"route_id" integer,
	"title" text NOT NULL,
	"min_correct_answers" integer DEFAULT 1 NOT NULL,
	"questions" jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "class_quizzes_title_check" CHECK (length(trim("class_quizzes"."title")) > 0),
	CONSTRAINT "class_quizzes_min_check" CHECK ("class_quizzes"."min_correct_answers" >= 1),
	CONSTRAINT "class_quizzes_questions_check" CHECK (jsonb_typeof("class_quizzes"."questions") = 'array' and jsonb_array_length("class_quizzes"."questions") >= 1)
);--> statement-breakpoint
ALTER TABLE "class_quizzes" ADD CONSTRAINT "class_quizzes_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_quizzes" ADD CONSTRAINT "class_quizzes_route_id_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."routes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "class_quizzes_class_idx" ON "class_quizzes" USING btree ("class_id");--> statement-breakpoint
CREATE TABLE "student_session_progress" (
	"id" serial PRIMARY KEY NOT NULL,
	"class_id" integer NOT NULL,
	"student_id" integer NOT NULL,
	"route_id" integer,
	"route_status" text DEFAULT 'not_started' NOT NULL,
	"completed_stops" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"total_stops" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "student_session_progress_status_check" CHECK ("student_session_progress"."route_status" in ('not_started', 'in_progress', 'completed')),
	CONSTRAINT "student_session_progress_stops_check" CHECK (jsonb_typeof("student_session_progress"."completed_stops") = 'array'),
	CONSTRAINT "student_session_progress_total_check" CHECK ("student_session_progress"."total_stops" >= 0)
);--> statement-breakpoint
ALTER TABLE "student_session_progress" ADD CONSTRAINT "student_session_progress_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_session_progress" ADD CONSTRAINT "student_session_progress_student_id_class_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."class_students"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_session_progress" ADD CONSTRAINT "student_session_progress_route_id_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."routes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "student_session_progress_class_student_idx" ON "student_session_progress" USING btree ("class_id","student_id");--> statement-breakpoint
CREATE TABLE "quiz_submissions" (
	"id" serial PRIMARY KEY NOT NULL,
	"quiz_id" integer NOT NULL,
	"class_id" integer NOT NULL,
	"student_id" integer NOT NULL,
	"answers" jsonb NOT NULL,
	"correct_count" integer NOT NULL,
	"total_questions" integer NOT NULL,
	"score_ten" double precision NOT NULL,
	"passed" boolean NOT NULL,
	"submitted_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "quiz_submissions_answers_check" CHECK (jsonb_typeof("quiz_submissions"."answers") = 'array'),
	CONSTRAINT "quiz_submissions_counts_check" CHECK ("quiz_submissions"."correct_count" >= 0 and "quiz_submissions"."total_questions" >= 1 and "quiz_submissions"."correct_count" <= "quiz_submissions"."total_questions"),
	CONSTRAINT "quiz_submissions_score_check" CHECK ("quiz_submissions"."score_ten" >= 0 and "quiz_submissions"."score_ten" <= 10)
);--> statement-breakpoint
ALTER TABLE "quiz_submissions" ADD CONSTRAINT "quiz_submissions_quiz_id_class_quizzes_id_fk" FOREIGN KEY ("quiz_id") REFERENCES "public"."class_quizzes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quiz_submissions" ADD CONSTRAINT "quiz_submissions_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quiz_submissions" ADD CONSTRAINT "quiz_submissions_student_id_class_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."class_students"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quiz_submissions_quiz_student_idx" ON "quiz_submissions" USING btree ("quiz_id","student_id");--> statement-breakpoint
CREATE INDEX "quiz_submissions_class_idx" ON "quiz_submissions" USING btree ("class_id");
