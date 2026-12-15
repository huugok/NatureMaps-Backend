import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { adventureEvents, adventureMissionClaims, adventureProfiles, editorialArticles, greenAreas, speciesEnrichments } from '../db/schema.js'
import { adventureState, awardPack, recordEvent, requireProfile, saveProfile } from './adventure.js'
import type { AdventureState, EventResult } from './adventure.js'
import { capture, capturedSpecies, catalogSpecies } from './adventureCaptures.js'
import { EVENT_XP, localDay, testToolsEnabled } from './adventureRules.js'
import { register } from './auth.js'
import { CatalogError } from './catalogError.js'

// Herramientas de prueba del modo aventura, solo para `npm run dev:local` (base en memoria).
// La app todavía no tiene «terminar ruta», así que sin esto no hay forma de probar los
// logros de distancia, Súperveloz o Madrugador. Están apagadas salvo que el proceso
// arranque con NM_PRUEBAS_AVENTURA=1, que solo pone scripts/dev-local.mjs.

export const TEST_ACTIONS = ['ruta', 'ruta-rapida', 'ruta-madrugada', 'caza', 'sobre', 'todo', 'reiniciar'] as const
export type TestAction = (typeof TEST_ACTIONS)[number]

/**
 * La última madrugada ya pasada, antes de las 8:00 en València (6:30 en invierno, 7:30 en
 * verano): la de hoy, o la de ayer si aún no ha llegado (de 0:00 a 6:30 en València).
 */
function earlyMorning(now: Date): Date {
  const today = new Date(`${localDay(now)}T05:30:00Z`)
  return today <= now ? today : new Date(today.getTime() - 24 * 60 * 60 * 1000)
}

async function route(userId: number, meters: number, minutes: number, now: Date): Promise<EventResult> {
  return recordEvent(userId, { kind: 'route_completed', ref: null, amount: meters, minutes, xp: EVENT_XP.route_completed }, now)
}

/** POST /aventura/pruebas: simula una ruta terminada o empieza de cero sin borrar sus datos de jugadora. */
export async function runTestAction(userId: number, action: unknown, now = new Date()): Promise<EventResult> {
  if (!testToolsEnabled()) throw new CatalogError(404, 'Las herramientas de prueba solo están en el backend local')
  if (!TEST_ACTIONS.includes(action as TestAction)) throw new CatalogError(400, 'Acción de prueba no válida')
  if (action === 'reiniciar') {
    await db.delete(adventureMissionClaims).where(eq(adventureMissionClaims.userId, userId))
    await db.delete(adventureEvents).where(eq(adventureEvents.userId, userId))
    // Se conservan los datos de la jugadora (país, nacimiento y cómo se la nombra: «ella») para no volver a pedirlos;
    // solo se quitan los premios aplicados y se vuelve a enseñar la guía.
    await db.update(adventureProfiles)
      .set({ appliedTitle: null, appliedFrame: null, appliedBackground: null, appliedMelody: null, guideSeen: false })
      .where(eq(adventureProfiles.userId, userId))
    return { recorded: true, xp: 0, newAchievements: [], state: await adventureState(userId, now) }
  }
  await requireProfile(userId)
  if (action === 'todo') return unlockEverything(userId, now)
  if (action === 'caza') return huntNext(userId, now)
  if (action === 'sobre') {
    await awardPack(userId, `prueba:${now.getTime()}`, now)
    return { recorded: true, xp: 0, newAchievements: [], state: await adventureState(userId, now) }
  }
  if (action === 'ruta') return route(userId, 3000, 45, now)
  // Súperveloz: 2 km o más en 20 minutos o menos.
  if (action === 'ruta-rapida') return route(userId, 2500, 15, now)
  // Madrugador: una ruta terminada antes de las 8:00.
  return route(userId, 2000, 30, earlyMorning(now))
}

/**
 * Especies del catálogo que tienen foto. Las pruebas solo marcan como cazadas estas: una
 * cazada sin foto sale en Mi colección como un hueco en blanco y parece un fallo.
 */
async function catalogWithPhoto() {
  const catalog = await catalogSpecies()
  if (catalog.length === 0) return catalog
  const rows = await db.selectDistinct({ id: speciesEnrichments.speciesId }).from(speciesEnrichments)
    .where(and(inArray(speciesEnrichments.speciesId, catalog.map((s) => s.speciesId)), isNotNull(speciesEnrichments.imageUrl)))
  const ok = new Set(rows.map((r) => r.id))
  return catalog.filter((s) => ok.has(s.speciesId))
}

/**
 * Caza simulada: registra, por el mismo camino que la cámara (POST /aventura/capturas), la
 * primera especie del catálogo que la jugadora aún no tiene. Gasta energía como una caza real,
 * así que «Caza 5 plantas» y «Descubre una planta nueva» avanzan igual que en la calle.
 */
async function huntNext(userId: number, now: Date): Promise<EventResult> {
  const [catalog, owned] = await Promise.all([catalogWithPhoto(), capturedSpecies(userId)])
  const next = catalog.find((s) => !owned.has(String(s.speciesId)))
  if (!next) throw new CatalogError(409, 'Ya tienes todas las especies del catálogo')
  const result = await capture(userId, { speciesId: next.speciesId }, now)
  if (result.status === 'sin-energia') throw new CatalogError(409, 'Sin energía: hoy ya has cazado 5 plantas (vuelve mañana o usa «Empezar de cero»)')
  return { recorded: result.status === 'registrada', xp: result.xp, newAchievements: result.newAchievements, state: result.state }
}

/**
 * Desbloquea todos los logros que no dependen de la caza, para revisar cómo se ven
 * conseguidos: 500 km (con una ruta rápida y otra de madrugada), 5 artículos, 5 zonas
 * verdes y 7 días seguidos. Las referencias son ficticias («prueba-…»).
 */
async function unlockEverything(userId: number, now: Date): Promise<EventResult> {
  const before = await adventureState(userId, now)
  const rows: (typeof adventureEvents.$inferInsert)[] = []
  const add = (kind: string, ref: string | null, at: Date, xp: number, amount = 0, minutes: number | null = null) =>
    rows.push({ userId, kind, ref, amount, minutes, xp, day: localDay(at), createdAt: at })
  for (let days = 7; days >= 1; days--) add('mode_opened', null, daysAgo(now, days, 9), EVENT_XP.mode_opened)
  for (let i = 0; i < 5; i++) {
    add('route_completed', null, daysAgo(now, i + 1), EVENT_XP.route_completed, 100_000, 1200)
    add('article_read', `prueba-${i + 1}`, daysAgo(now, i + 1, 20), EVENT_XP.article_read)
    add('green_area_visited', `prueba-${i + 1}`, daysAgo(now, i + 1, 12), EVENT_XP.green_area_visited)
  }
  // NM-29: especies del catálogo con foto primero (salen en Mi colección); si no llegan a 120, se completa con especies de prueba.
  const catalog = (await catalogWithPhoto()).map((s) => String(s.speciesId))
  const owned = await capturedSpecies(userId)
  const refs = [...catalog, ...Array.from({ length: 120 }, (_, i) => `prueba-${i + 1}`)].filter((ref) => !owned.has(ref)).slice(0, Math.max(0, 120 - owned.size))
  refs.forEach((ref, i) => add('capture', ref, daysAgo(now, 1 + (i % 7), 11), EVENT_XP.capture))
  add('route_completed', null, daysAgo(now, 1, 10), EVENT_XP.route_completed, 2500, 15)
  add('route_completed', null, earlyMorning(new Date(now.getTime() - 86_400_000)), EVENT_XP.route_completed, 2000, 30)
  await db.insert(adventureEvents).values(rows)
  const state = await adventureState(userId, now)
  const had = new Set(before.achievements.filter((a) => a.unlocked).map((a) => a.id))
  const gained = rows.reduce((sum, r) => sum + (r.xp ?? 0), 0)
  return { recorded: true, xp: gained, newAchievements: state.achievements.filter((a) => a.unlocked && !had.has(a.id)).map((a) => a.id), state }
}

export const DEMO_PLAYER = { name: 'Jugadora Demo', email: 'jugadora@naturemaps.test', password: 'naturemaps' }

function daysAgo(now: Date, days: number, hour = 18): Date {
  const date = new Date(`${localDay(new Date(now.getTime() - days * 86_400_000))}T00:00:00Z`)
  date.setUTCHours(hour)
  return date
}

/**
 * Jugadora con progreso a medias para probar el modo sin empezar de cero:
 * 12 km en rutas (Semilla y Plántula conseguidas), 4 de 5 artículos y zonas verdes,
 * 6 días seguidos abriendo el modo (al abrirlo hoy completa la racha) y nivel 3 a
 * 20 XP del 4. La guía de la primera vez sigue sin ver.
 */
export async function seedDemoPlayer(now = new Date()): Promise<string> {
  const user = await register({ ...DEMO_PLAYER, isTeacher: false, acceptTerms: true })
  await saveProfile(user.id, { country: 'ES', birthDate: '2000-04-23', titleForm: 'ella', confirm: true }, now)

  const articles = await db.select({ slug: editorialArticles.slug }).from(editorialArticles).orderBy(editorialArticles.slug).limit(4)
  const areas = await db.selectDistinct({ group: greenAreas.groupSlug }).from(greenAreas).orderBy(greenAreas.groupSlug).limit(4)
  const rows: (typeof adventureEvents.$inferInsert)[] = []
  const add = (kind: string, ref: string | null, at: Date, xp: number, amount = 0, minutes: number | null = null) =>
    rows.push({ userId: user.id, kind, ref, amount, minutes, xp, day: localDay(at), createdAt: at })

  for (let days = 6; days >= 1; days--) add('mode_opened', null, daysAgo(now, days, 9), EVENT_XP.mode_opened)
  for (let days = 4; days >= 1; days--) add('route_completed', null, daysAgo(now, days), EVENT_XP.route_completed, 3000, 45)
  articles.forEach((a, i) => add('article_read', a.slug, daysAgo(now, 2 + i % 2, 20), EVENT_XP.article_read))
  areas.forEach((a, i) => add('green_area_visited', a.group, daysAgo(now, 3 + i % 2, 12), EVENT_XP.green_area_visited))
  await db.insert(adventureEvents).values(rows)
  // Un sobre de semillas ya ganado: la caza con semillas sale desbloqueada para probarla.
  await awardPack(user.id, 'demo', now)

  const state: AdventureState = await adventureState(user.id, now)
  const [counted] = await db.select({ total: sql<number>`count(*)::int` }).from(adventureEvents).where(eq(adventureEvents.userId, user.id))
  return `${DEMO_PLAYER.email} / ${DEMO_PLAYER.password} — nivel ${state.level} (${state.xpInLevel}/${state.xpForNext} XP), ${counted?.total ?? 0} actividades`
}
