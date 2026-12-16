import { sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { boolean, check, date, doublePrecision, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'

// Cuentas con contraseña: paseantes, jugadores y profesores. Los alumnos no tienen cuenta
// aquí: entran con el código de su clase y su correo (tabla class_students).
// `password_hash` es nullable solo porque la tabla ya existía en el scaffold; el registro
// siempre la rellena (scrypt, formato `scrypt$<sal>$<hash>`). El correo se guarda en minúsculas.
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash'),
  // Casilla «Soy profesor» del registro: da acceso al modo educativo (el panel llega después).
  isTeacher: boolean('is_teacher').notNull().default(false),
  isAdmin: boolean('is_admin').notNull().default(false),
  // Último modo elegido (null = aún no ha elegido). Se guarda en la cuenta para que la app
  // abra el mismo modo en cualquier dispositivo. «educativo» solo lo usan profesores.
  mode: text('mode'),
  // Aceptación de las condiciones de uso y la política de privacidad al registrarse: cuándo
  // y qué versión de los textos, para poder demostrar el consentimiento (art. 7.1 RGPD).
  // null en las cuentas creadas antes de pedirla.
  termsAcceptedAt: timestamp('terms_accepted_at'),
  termsVersion: text('terms_version'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  check('users_email_lower_check', sql`${table.email} = lower(${table.email})`),
  check('users_mode_check', sql`${table.mode} is null or ${table.mode} in ('aventura', 'descubridor', 'esencial', 'educativo')`),
])

// Clase de un profesor. `code` es el identificador que el profesor comparte con sus
// alumnos (como el «room name» de Socrative). El generado tiene 6 caracteres sin ambiguos
// (sin 0/O, 1/I/L); el profesor también puede escribir el suyo: 4-12 letras o cifras.
export const classes = pgTable('classes', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  teacherId: integer('teacher_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  // Curso de la clase («4º Primaria», «2º ESO»…): decide el nivel del test final (básico,
  // medio o avanzado). Null en las clases creadas antes del modo educativo.
  course: text('course'),
  // Ruta del catálogo que recorre la clase. Si se borra la ruta, la clase se queda sin ruta.
  routeId: integer('route_id').references((): AnyPgColumn => routes.id, { onDelete: 'set null' }),
  // Cuándo publicó el profesor el test final (NM-33). Null = aún no pueden hacerlo los alumnos.
  testPublishedAt: timestamp('test_published_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('classes_teacher_idx').on(table.teacherId),
  check('classes_code_check', sql`${table.code} ~ '^[A-Z0-9]{4,12}$'`),
  check('classes_name_check', sql`length(trim(${table.name})) > 0`),
])

// Alumnos dados de alta por el profesor. Entran con código de clase + correo, sin
// contraseña; solo pueden usar el modo educativo de su clase.
export const classStudents = pgTable('class_students', {
  id: serial('id').primaryKey(),
  classId: integer('class_id').notNull().references(() => classes.id, { onDelete: 'cascade' }),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('class_students_class_email_idx').on(table.classId, table.email),
  check('class_students_email_lower_check', sql`${table.email} = lower(${table.email})`),
  check('class_students_name_check', sql`length(trim(${table.firstName})) > 0 and length(trim(${table.lastName})) > 0`),
])

// Resultado del test final de un alumno. Una fila por alumno (repetir el test la sustituye).
// `answers` guarda, por pregunta, el enunciado y si acertó, para poder sacar el acierto por
// pregunta sin depender de que el banco de preguntas siga igual.
export interface AttemptAnswer { questionId: number, prompt: string, correct: boolean, choice?: number | null }

export const testAttempts = pgTable('test_attempts', {
  id: serial('id').primaryKey(),
  classId: integer('class_id').notNull().references(() => classes.id, { onDelete: 'cascade' }),
  studentId: integer('student_id').notNull().references(() => classStudents.id, { onDelete: 'cascade' }),
  correct: integer('correct').notNull(),
  total: integer('total').notNull(),
  durationSeconds: integer('duration_seconds'),
  answers: jsonb('answers').$type<AttemptAnswer[]>().notNull(),
  finishedAt: timestamp('finished_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('test_attempts_student_idx').on(table.studentId),
  index('test_attempts_class_idx').on(table.classId),
  check('test_attempts_score_check', sql`${table.total} > 0 and ${table.correct} >= 0 and ${table.correct} <= ${table.total}`),
])

// Banco de preguntas del test final (NM-33). Las predefinidas (teacher_id null) se crean con
// `ensureQuestionBank` y llevan `template_key` para no duplicarse; las propias son de un
// profesor: compartidas con todas sus clases (class_id null) o solo con una.
// `options` es un array de textos y `correct_index` apunta a la correcta (en verdadero/falso
// son siempre «Verdadero» y «Falso»).
export const eduQuestions = pgTable('edu_questions', {
  id: serial('id').primaryKey(),
  type: text('type').notNull(),
  level: text('level').notNull(),
  prompt: text('prompt').notNull(),
  options: jsonb('options').$type<string[]>().notNull(),
  correctIndex: integer('correct_index').notNull(),
  explanation: text('explanation'),
  templateKey: text('template_key'),
  teacherId: integer('teacher_id').references(() => users.id, { onDelete: 'cascade' }),
  classId: integer('class_id').references(() => classes.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('edu_questions_template_key_idx').on(table.templateKey),
  index('edu_questions_teacher_idx').on(table.teacherId),
  check('edu_questions_type_check', sql`${table.type} in ('multiple', 'true_false')`),
  check('edu_questions_level_check', sql`${table.level} in ('basico', 'medio', 'avanzado')`),
  check('edu_questions_options_check', sql`jsonb_typeof(${table.options}) = 'array' and jsonb_array_length(${table.options}) between 2 and 5 and ${table.correctIndex} >= 0 and ${table.correctIndex} < jsonb_array_length(${table.options})`),
  check('edu_questions_prompt_check', sql`length(trim(${table.prompt})) > 0`),
])

// Preguntas elegidas por el profesor para el test de una clase, en orden.
export const classTestQuestions = pgTable('class_test_questions', {
  classId: integer('class_id').notNull().references(() => classes.id, { onDelete: 'cascade' }),
  questionId: integer('question_id').notNull().references(() => eduQuestions.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
}, (table) => [
  primaryKey({ columns: [table.classId, table.questionId] }),
  index('class_test_questions_class_idx').on(table.classId, table.position),
])

// Fuente externa de datos: quién la publica, con qué licencia y cuándo se descargó por última vez.
// `code` es el mismo valor que guardan species.source y plant_locations.source (texto, sin clave
// foránea porque esas columnas ya existen como texto libre). Una fila por fuente, no por descarga.
export const dataSources = pgTable('data_sources', {
  id: serial('id').primaryKey(),
  code: text('code').notNull(),
  provider: text('provider').notNull(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  license: text('license').notNull(),
  licenseUrl: text('license_url').notNull(),
  attribution: text('attribution').notNull(),
  logoUrl: text('logo_url'),
  lastDownloadedAt: timestamp('last_downloaded_at', { withTimezone: true }),
}, (table) => [
  uniqueIndex('data_sources_code_unique').on(table.code),
  check('data_sources_text_check', sql`length(trim(${table.code})) > 0 and length(trim(${table.provider})) > 0 and length(trim(${table.name})) > 0 and length(trim(${table.url})) > 0 and length(trim(${table.license})) > 0 and length(trim(${table.licenseUrl})) > 0 and length(trim(${table.attribution})) > 0`),
])

// Names are matched within one source, not assumed to be global taxonomic IDs.
export const species = pgTable('species', {
  id: serial('id').primaryKey(),
  scientificName: text('scientific_name').notNull(),
  source: text('source').notNull(),
}, (table) => [
  uniqueIndex('species_source_name_unique').on(table.source, table.scientificName),
  check('species_name_check', sql`length(trim(${table.scientificName})) > 0 and length(trim(${table.source})) > 0`),
])

export const plantLocations = pgTable('plant_locations', {
  id: serial('id').primaryKey(),
  speciesId: integer('species_id').references(() => species.id, { onDelete: 'restrict' }),
  // Zona verde que contiene el ejemplar (NM-08). La calcula el import de zonas
  // verdes con punto-en-polígono; null = arbolado viario fuera de cualquier zona.
  greenAreaId: integer('green_area_id').references((): AnyPgColumn => greenAreas.id, { onDelete: 'set null' }),
  reportedScientificName: text('reported_scientific_name'),
  latitude: doublePrecision('latitude').notNull(),
  longitude: doublePrecision('longitude').notNull(),
  district: text('district'),
  neighborhood: text('neighborhood'),
  source: text('source').notNull(),
  externalId: text('external_id').notNull(),
  sourceUrl: text('source_url').notNull(),
  importedAt: timestamp('imported_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('plant_locations_source_external_unique').on(table.source, table.externalId),
  index('plant_locations_species_idx').on(table.speciesId),
  index('plant_locations_green_area_idx').on(table.greenAreaId),
  index('plant_locations_coordinates_idx').on(table.latitude, table.longitude),
  check('plant_locations_latitude_check', sql`${table.latitude} between -90 and 90`),
  check('plant_locations_longitude_check', sql`${table.longitude} between -180 and 180`),
  check('plant_locations_source_check', sql`length(trim(${table.source})) > 0 and length(trim(${table.externalId})) > 0 and length(trim(${table.sourceUrl})) > 0`),
])

// Names belong to the particular inventory entry: macho/hembra must not be mixed.
// The source is inherited from plant_locations; no duplicate source metadata.
export const plantNames = pgTable('plant_names', {
  id: serial('id').primaryKey(),
  plantLocationId: integer('plant_location_id').notNull().references(() => plantLocations.id, { onDelete: 'cascade' }),
  language: text('language').notNull(),
  name: text('name').notNull(),
}, (table) => [
  uniqueIndex('plant_names_location_language_unique').on(table.plantLocationId, table.language),
  check('plant_names_nonempty_check', sql`length(trim(${table.name})) > 0 and length(trim(${table.language})) > 0`),
])

// One enrichment per species/provider/language. Keep text and photo credits here.
export const speciesEnrichments = pgTable('species_enrichments', {
  id: serial('id').primaryKey(),
  speciesId: integer('species_id').notNull().references(() => species.id, { onDelete: 'cascade' }),
  source: text('source').notNull().default('WIKIPEDIA'),
  language: text('language').notNull(),
  sourceUrl: text('source_url').notNull(),
  wikidataId: text('wikidata_id'),
  description: text('description'),
  extract: text('extract'),
  license: text('license'),
  licenseUrl: text('license_url'),
  imageUrl: text('image_url'),
  imageSourceUrl: text('image_source_url'),
  imageAuthor: text('image_author'),
  imageLicense: text('image_license'),
  imageLicenseUrl: text('image_license_url'),
  imageAttribution: text('image_attribution'),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('species_enrichments_species_source_language_unique').on(table.speciesId, table.source, table.language),
  check('species_enrichments_text_check', sql`coalesce(length(trim(${table.extract})), 0) > 0 or coalesce(length(trim(${table.description})), 0) > 0`),
  check('species_enrichments_source_check', sql`length(trim(${table.source})) > 0 and length(trim(${table.language})) > 0 and length(trim(${table.sourceUrl})) > 0`),
  check('species_enrichments_image_check', sql`${table.imageUrl} is null or (${table.imageSourceUrl} is not null and ${table.imageAuthor} is not null and ${table.imageLicense} is not null and ${table.imageLicenseUrl} is not null and ${table.imageAttribution} is not null)`),
])

// Curated editorial ficha content, one row per species and language. It is
// written by the team (seed), not fetched: species_enrichments stays the
// Wikipedia-only table, with its own semantics and image credit checks.
// `family` is Latin and language-neutral, but it lives on the same row because
// it is seeded and read together with the localized editorial text.
// Photos never live here: they come from species_enrichments with credits.
export const speciesProfiles = pgTable('species_profiles', {
  id: serial('id').primaryKey(),
  speciesId: integer('species_id').notNull().references(() => species.id, { onDelete: 'cascade' }),
  language: text('language').notNull(),
  description: text('description'),
  family: text('family'),
  flowering: text('flowering'),
  curiosity: text('curiosity'),
  sources: jsonb('sources'),
}, (table) => [
  uniqueIndex('species_profiles_species_language_unique').on(table.speciesId, table.language),
  check('species_profiles_text_check', sql`coalesce(length(trim(${table.description})), 0) > 0 or coalesce(length(trim(${table.curiosity})), 0) > 0`),
  check('species_profiles_sources_check', sql`${table.sources} is null or jsonb_typeof(${table.sources}) = 'array'`),
  check('species_profiles_language_check', sql`length(trim(${table.language})) > 0`),
])

// Periodos observados/curados de floración. Una especie puede florecer en más
// de un intervalo y cada intervalo conserva su procedencia y ámbito geográfico.
export const speciesFloweringPeriods = pgTable('species_flowering_periods', {
  id: serial('id').primaryKey(),
  speciesId: integer('species_id').notNull().references(() => species.id, { onDelete: 'cascade' }),
  startMonth: integer('start_month').notNull(),
  endMonth: integer('end_month').notNull(),
  region: text('region').notNull(),
  sourceName: text('source_name').notNull(),
  sourceUrl: text('source_url').notNull(),
}, (table) => [
  index('species_flowering_periods_species_idx').on(table.speciesId),
  index('species_flowering_periods_months_idx').on(table.startMonth, table.endMonth),
  check('species_flowering_periods_month_check', sql`${table.startMonth} between 1 and 12 and ${table.endMonth} between 1 and 12`),
  check('species_flowering_periods_region_check', sql`length(trim(${table.region})) > 0 and length(trim(${table.sourceName})) > 0 and length(trim(${table.sourceUrl})) > 0`),
  uniqueIndex('species_flowering_periods_unique').on(table.speciesId, table.startMonth, table.endMonth, table.region, table.sourceUrl),
])

// Puntos de interés histórico-culturales del mapa (NM-06, PA 2859-2861). Una
// fila por elemento del geoportal municipal; la descripción y la imagen se
// enriquecen desde Wikidata/Wikimedia con sus créditos, como en species_enrichments.
// `source` repite el patrón de plant_locations (código de data_sources, sin FK).
export const pois = pgTable('pois', {
  id: serial('id').primaryKey(),
  source: text('source').notNull(),
  externalId: text('external_id').notNull(),
  name: text('name').notNull(),
  // Clasificación propia del POI ('monumento', 'recurso-turistico'), no el valor bruto de la fuente.
  category: text('category').notNull(),
  description: text('description'),
  imageUrl: text('image_url'),
  imageSourceUrl: text('image_source_url'),
  imageAuthor: text('image_author'),
  imageLicense: text('image_license'),
  imageLicenseUrl: text('image_license_url'),
  imageAttribution: text('image_attribution'),
  // Dirección corta si la fuente la trae; el mapa siempre tiene las coordenadas.
  address: text('address'),
  latitude: doublePrecision('latitude').notNull(),
  longitude: doublePrecision('longitude').notNull(),
  sourceUrl: text('source_url').notNull(),
  // Documento oficial de la fuente (fichas de patrimonio en PDF) y ficha Wikidata.
  infoUrl: text('info_url'),
  wikidataId: text('wikidata_id'),
  wikipediaUrl: text('wikipedia_url'),
  enrichedAt: timestamp('enriched_at', { withTimezone: true }),
  importedAt: timestamp('imported_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('pois_source_external_unique').on(table.source, table.externalId),
  index('pois_coordinates_idx').on(table.latitude, table.longitude),
  check('pois_latitude_check', sql`${table.latitude} between -90 and 90`),
  check('pois_longitude_check', sql`${table.longitude} between -180 and 180`),
  check('pois_text_check', sql`length(trim(${table.source})) > 0 and length(trim(${table.externalId})) > 0 and length(trim(${table.name})) > 0 and length(trim(${table.category})) > 0 and length(trim(${table.sourceUrl})) > 0`),
  check('pois_image_check', sql`${table.imageUrl} is null or (${table.imageSourceUrl} is not null and ${table.imageAuthor} is not null and ${table.imageLicense} is not null and ${table.imageLicenseUrl} is not null and ${table.imageAttribution} is not null)`),
])

/** Comercios patrocinadores: entidades propias, como plantas o POIs. Se cargan
 *  al entrar al mapa y se pintan con el mismo punto que los POIs, en rosa. */
export const sponsors = pgTable('sponsors', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  businessName: text('business_name').notNull(),
  address: text('address').notNull(),
  latitude: doublePrecision('latitude').notNull(),
  longitude: doublePrecision('longitude').notNull(),
}, (table) => [
  uniqueIndex('sponsors_business_name_unique').on(table.businessName),
  index('sponsors_coordinates_idx').on(table.latitude, table.longitude),
  check('sponsors_text_check', sql`length(trim(${table.businessName})) > 0 and length(trim(${table.address})) > 0`),
  check('sponsors_latitude_check', sql`${table.latitude} between -90 and 90`),
  check('sponsors_longitude_check', sql`${table.longitude} between -180 and 180`),
])

// Catálogo de rutas botánico-culturales predefinidas. Cada fila es una ruta
// calculada una vez con Valhalla (UT de rutas) y guardada tal cual: la ficha la
// pinta sin volver a llamar al motor de rutas. `theme` es el contenido de las
// paradas y `shape` la forma que quedó el recorrido (circular o lineal cuando
// la zona no daba para cerrar el anillo).
export type RouteStopKind = 'planta' | 'poi' | 'sponsor'

export type RouteStop = {
  kind: RouteStopKind
  id: number
  name: string
  latitude: number
  longitude: number
  /** Especie del catálogo cuando la parada es una planta identificada; null en
   * POIs y plantas sin enlazar. Permite abrir su ficha real desde el mapa. */
  speciesId: number | null
  /** Nombre comercial y ubicación básica del patrocinador (solo `sponsor`). */
  businessName?: string
  sponsorLocation?: string
}

export type RoutePoint = { latitude: number, longitude: number }

export const routes = pgTable('routes', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  // Contenido de las paradas: botánica (plantas), cultural (POIs) o mixta.
  theme: text('theme').notNull(),
  // Forma del recorrido: circular (anillo cerrado) o lineal (dirección general).
  shape: text('shape').notNull(),
  // Categoría de longitud objetivo: corta (1–3 km), media (4–7 km), larga (8+ km).
  lengthCategory: text('length_category').notNull(),
  // Distancia y duración reales medidas por Valhalla, no estimadas.
  distanceMeters: integer('distance_meters').notNull(),
  durationSeconds: integer('duration_seconds').notNull(),
  startLatitude: doublePrecision('start_latitude').notNull(),
  startLongitude: doublePrecision('start_longitude').notNull(),
  description: text('description').notNull(),
  // Paradas en el orden del recorrido; el punto de partida va aparte.
  stops: jsonb('stops').$type<RouteStop[]>().notNull(),
  // Geometría completa del recorrido (ya decodificada de la polilínea de Valhalla).
  path: jsonb('path').$type<RoutePoint[]>().notNull(),
  generatedAt: timestamp('generated_at', { withTimezone: true }).defaultNow().notNull(),
  // Propietario real (FK a users): 1 = usuario sistema «Predeterminado» (catálogo,
  // solo editable por admin); id del usuario autenticado para rutas con origen «Usuario».
  userId: integer('user_id').notNull().default(1).references(() => users.id, { onDelete: 'cascade' }),
  origin: text('origen').notNull().default('Predeterminado'),
}, (table) => [
  uniqueIndex('routes_name_unique').on(table.name),
  index('routes_user_idx').on(table.userId),
  check('routes_theme_check', sql`${table.theme} in ('botanica', 'cultural', 'mixta', 'sponsor')`),
  check('routes_shape_check', sql`${table.shape} in ('circular', 'lineal')`),
  check('routes_length_category_check', sql`${table.lengthCategory} in ('corta', 'media', 'larga')`),
  check('routes_text_check', sql`length(trim(${table.name})) > 0 and length(trim(${table.description})) > 0`),
  check('routes_values_check', sql`${table.distanceMeters} > 0 and ${table.durationSeconds} > 0`),
  check('routes_origin_check', sql`${table.origin} in ('Predeterminado', 'Administración', 'Usuario')`),
  check('routes_json_check', sql`jsonb_typeof(${table.stops}) = 'array' and jsonb_typeof(${table.path}) = 'array' and jsonb_array_length(${table.path}) >= 2`),
  check('routes_coordinates_check', sql`${table.startLatitude} between -90 and 90 and ${table.startLongitude} between -180 and 180`),
])

// Contenido curado de la ficha del POI (NM-06), una fila por POI e idioma. Se
// siembra desde Wikipedia con títulos elegidos a mano (seedPoiProfiles), no se
// adivina por nombre: un monumento con la descripción de otro sería peor que no
// tener descripción. NM-09 sustituirá estos textos por contenido editorial propio.
// La foto no vive aquí: va en `pois` con sus créditos verificados.
export const poiProfiles = pgTable('poi_profiles', {
  id: serial('id').primaryKey(),
  poiId: integer('poi_id').notNull().references(() => pois.id, { onDelete: 'cascade' }),
  language: text('language').notNull(),
  description: text('description').notNull(),
  source: text('source').notNull().default('WIKIPEDIA'),
  sourceUrl: text('source_url').notNull(),
  license: text('license'),
  licenseUrl: text('license_url'),
}, (table) => [
  uniqueIndex('poi_profiles_poi_language_unique').on(table.poiId, table.language),
  check('poi_profiles_text_check', sql`length(trim(${table.description})) > 0 and length(trim(${table.language})) > 0 and length(trim(${table.sourceUrl})) > 0`),
])

// Zonas verdes municipales (NM-08): polígonos de la capa «Espais Verds» del
// geoportal. Una fila por polígono de la fuente (`id_jardin`). `group_slug`
// reúne los polígonos que el visitante entiende como un solo parque (los 18
// tramos del Jardín del Turia) y da un identificador estable y legible para
// enlazar artículos y fichas. `name` es el nombre que se muestra: el curado si
// la zona está en la lista de curación, o el de la fuente normalizado.
// La geometría es GeoJSON (Polygon/MultiPolygon, WGS84) en jsonb: sin PostGIS,
// porque los tests corren en PGlite y el cruce espacial se hace en el import.
export const greenAreas = pgTable('green_areas', {
  id: serial('id').primaryKey(),
  source: text('source').notNull(),
  externalId: text('external_id').notNull(),
  name: text('name').notNull(),
  reportedName: text('reported_name').notNull(),
  groupSlug: text('group_slug').notNull(),
  typology: text('typology'),
  neighborhood: text('neighborhood'),
  areaM2: doublePrecision('area_m2'),
  // true: parque o jardín que se pinta en la capa del mapa; false: isleta,
  // bulevar o acompañamiento viario, que solo sirve para situar ejemplares.
  featured: boolean('featured').notNull().default(false),
  geometry: jsonb('geometry').notNull(),
  minLatitude: doublePrecision('min_latitude').notNull(),
  maxLatitude: doublePrecision('max_latitude').notNull(),
  minLongitude: doublePrecision('min_longitude').notNull(),
  maxLongitude: doublePrecision('max_longitude').notNull(),
  latitude: doublePrecision('latitude').notNull(),
  longitude: doublePrecision('longitude').notNull(),
  sourceUrl: text('source_url').notNull(),
  importedAt: timestamp('imported_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('green_areas_source_external_unique').on(table.source, table.externalId),
  index('green_areas_group_idx').on(table.groupSlug),
  index('green_areas_bbox_idx').on(table.minLatitude, table.maxLatitude, table.minLongitude, table.maxLongitude),
  check('green_areas_text_check', sql`length(trim(${table.source})) > 0 and length(trim(${table.externalId})) > 0 and length(trim(${table.name})) > 0 and length(trim(${table.groupSlug})) > 0 and length(trim(${table.sourceUrl})) > 0`),
  check('green_areas_geometry_check', sql`jsonb_typeof(${table.geometry}) = 'object'`),
  check('green_areas_bbox_check', sql`${table.minLatitude} <= ${table.maxLatitude} and ${table.minLongitude} <= ${table.maxLongitude} and ${table.latitude} between -90 and 90 and ${table.longitude} between -180 and 180`),
])

// Contenido editorial de flora y zonas verdes (NM-08), una fila por artículo e
// idioma. `topic` es la sección temática ('flora', 'parques', 'jardines',
// 'paisajismo'). `green_area_group` enlaza el artículo con una zona verde por
// su `group_slug` (texto, sin FK: el grupo no es único en green_areas y el
// artículo puede sembrarse antes de importar las zonas). Los textos son propios
// del equipo, redactados a partir de las fuentes que se listan en `sources`
// (lista de `{name, description, url}`, igual que species_profiles: RNF6).
export const editorialArticles = pgTable('editorial_articles', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull(),
  language: text('language').notNull(),
  topic: text('topic').notNull(),
  greenAreaGroup: text('green_area_group'),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  body: text('body').notNull(),
  sources: jsonb('sources').notNull(),
  position: integer('position').notNull().default(0),
}, (table) => [
  uniqueIndex('editorial_articles_slug_language_unique').on(table.slug, table.language),
  index('editorial_articles_topic_idx').on(table.topic),
  index('editorial_articles_group_idx').on(table.greenAreaGroup),
  check('editorial_articles_text_check', sql`length(trim(${table.slug})) > 0 and length(trim(${table.language})) > 0 and length(trim(${table.title})) > 0 and length(trim(${table.summary})) > 0 and length(trim(${table.body})) > 0`),
  check('editorial_articles_topic_check', sql`${table.topic} in ('flora', 'parques', 'jardines', 'paisajismo', 'historia', 'entorno-urbano', 'tradiciones', 'gastronomia')`),
  check('editorial_articles_sources_check', sql`jsonb_typeof(${table.sources}) = 'array' and jsonb_array_length(${table.sources}) > 0`),
])

// Modo aventura: perfil de jugador, eventos que dan XP y avanzan logros y misiones, y
// misiones recogidas. Solo cuentas con contraseña (los alumnos usan el modo educativo).
// El progreso no se guarda acumulado: se calcula a partir de los eventos, así un logro
// o una misión no pueden quedar desincronizados de lo que el jugador ha hecho.
export const adventureProfiles = pgTable('adventure_profiles', {
  userId: integer('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  // País (ISO 3166-1 alfa-2) y fecha de nacimiento: se piden al entrar al modo, con
  // confirmación de que son correctos, para guardar los logros y unir comunidades.
  country: text('country').notNull(),
  birthDate: date('birth_date', { mode: 'string' }).notNull(),
  // Cómo se nombra al jugador en títulos y logros: «ella», «el» o «neutro».
  titleForm: text('title_form').notNull().default('neutro'),
  // Premios aplicados (identificadores del catálogo de recompensas; null = ninguno).
  appliedTitle: text('applied_title'),
  appliedFrame: text('applied_frame'),
  appliedBackground: text('applied_background'),
  appliedMelody: text('applied_melody'),
  // La guía de bocadillos solo se enseña la primera vez.
  guideSeen: boolean('guide_seen').notNull().default(false),
  dataConfirmedAt: timestamp('data_confirmed_at').defaultNow().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  check('adventure_profiles_country_check', sql`${table.country} ~ '^[A-Z]{2}$'`),
  check('adventure_profiles_title_form_check', sql`${table.titleForm} in ('ella', 'el', 'neutro')`),
])

// Cada cosa que hace el jugador en el modo. `ref` identifica el objeto (slug del
// artículo, grupo de la zona verde, id de la ruta o de la especie); `amount` son metros
// caminados y `minutes` la duración de una ruta. `xp` es la experiencia que dio.
export const adventureEvents = pgTable('adventure_events', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  ref: text('ref'),
  amount: integer('amount').notNull().default(0),
  minutes: integer('minutes'),
  xp: integer('xp').notNull().default(0),
  // Día del evento en hora de Valencia (las misiones diarias y las rachas van por día local).
  day: date('day', { mode: 'string' }).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('adventure_events_user_kind_idx').on(table.userId, table.kind),
  check('adventure_events_amount_check', sql`${table.amount} >= 0 and (${table.minutes} is null or ${table.minutes} >= 0) and ${table.xp} >= 0`),
])

// Misiones recogidas. `period` es el día (diarias), la semana ISO (semanales) o
// 'siempre' (aventurero): una misión se puede recoger una vez por periodo.
export const adventureMissionClaims = pgTable('adventure_mission_claims', {
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  mission: text('mission').notNull(),
  period: text('period').notNull(),
  xp: integer('xp').notNull(),
  claimedAt: timestamp('claimed_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('adventure_mission_claims_unique').on(table.userId, table.mission, table.period),
])

// Favoritos guardados por el usuario (plantas, lugares y rutas; sin monumentos).
export const userFavorites = pgTable('user_favorites', {
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  itemKey: text('item_key').notNull(),
  title: text('title').notNull(),
  subtitle: text('subtitle'),
  imageUrl: text('image_url'),
  speciesId: integer('species_id'),
  scientificName: text('scientific_name'),
  groupSlug: text('group_slug'),
  routeId: integer('route_id'),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  savedAt: timestamp('saved_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ name: 'user_favorites_pk', columns: [table.userId, table.kind, table.itemKey] }),
  index('user_favorites_user_saved_idx').on(table.userId, table.savedAt),
  check('user_favorites_kind_check', sql`${table.kind} in ('plant', 'place', 'route')`),
  check('user_favorites_text_check', sql`length(trim(${table.itemKey})) > 0 and length(trim(${table.title})) > 0`),
])

// Historial de interacciones del usuario (buscado, identificado, visitado).
// Clave primaria por (user_id, kind, item_key) para evitar duplicados haciendo upsert.
export const userHistory = pgTable('user_history', {
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  itemKey: text('item_key').notNull(),
  title: text('title').notNull(),
  subtitle: text('subtitle'),
  imageUrl: text('image_url'),
  speciesId: integer('species_id'),
  scientificName: text('scientific_name'),
  groupSlug: text('group_slug'),
  routeId: integer('route_id'),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  interaction: text('interaction').notNull(),
  context: text('context'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ name: 'user_history_pk', columns: [table.userId, table.kind, table.itemKey] }),
  index('user_history_user_updated_idx').on(table.userId, table.updatedAt),
  check('user_history_kind_check', sql`${table.kind} in ('plant', 'place', 'route')`),
  check('user_history_interaction_check', sql`${table.interaction} in ('searched', 'identified', 'visited')`),
  check('user_history_text_check', sql`length(trim(${table.itemKey})) > 0 and length(trim(${table.title})) > 0`),
])
