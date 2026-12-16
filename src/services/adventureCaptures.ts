import { and, count, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { adventureEvents, plantLocations, species } from '../db/schema.js'
import { CatalogError } from './catalogError.js'
import { SAME_PLANT, matchKey } from './taxonomyNames.js'
import { adventureState, recordEvent, requireProfile } from './adventure.js'
import type { AdventureState } from './adventure.js'
import { EVENT_XP, SEEDS_PER_HUNT, localDay } from './adventureRules.js'
import { registerCacheReset } from './ttlCache.js'

// NM-29 · Caza de especies. El catálogo del juego son las 120 especies con más ejemplares
// en el inventario de Valencia: las que de verdad se pueden encontrar paseando. Cazar una
// especie del catálogo que aún no tienes da XP y gasta una de las 5 energías del día.
// Cualquier otra foto (fuera del catálogo, repetida o sin energía) no da XP ni gasta, pero se
// apunta como evento `photo` para que cuente en las misiones de «Caza N plantas».

export const CATALOG_SIZE = 120
export const DAILY_ENERGY = 5
/** Radio del aviso «Hay una planta del catálogo cerca». */
export const NEARBY_RADIUS_METERS = 300

export interface CatalogEntry {
  speciesId: number
  scientificName: string
  locations: number
  captured: boolean
  capturedAt: string | null
}

export interface PhotographedSpecies {
  /** null si la especie no está en el inventario de Valencia. */
  speciesId: number | null
  scientificName: string
}

export interface Energy {
  left: number
  max: number
}

export type CaptureStatus = 'registrada' | 'ya-registrada' | 'fuera-del-catalogo' | 'sin-energia' | 'sin-semillas' | 'no-coincide'

export interface CaptureResult {
  status: CaptureStatus
  /** null si la planta identificada no está en el inventario de Valencia. */
  speciesId: number | null
  xp: number
  newAchievements: string[]
  energy: Energy
  state: AdventureState
}

let catalogCache: { at: number; ids: { speciesId: number; scientificName: string; locations: number }[] } | null = null
const CATALOG_TTL_MS = 60 * 60_000

/** Especies del catálogo (ordenadas de más a menos ejemplares). Se cachea 60 minutos. */
export async function catalogSpecies(now = Date.now()) {
  if (catalogCache && now - catalogCache.at < CATALOG_TTL_MS) return catalogCache.ids
  const rows = await db
    .select({ speciesId: species.id, scientificName: species.scientificName, locations: count(plantLocations.id) })
    .from(species)
    .innerJoin(plantLocations, eq(plantLocations.speciesId, species.id))
    .groupBy(species.id, species.scientificName)
    .orderBy(desc(count(plantLocations.id)), species.scientificName)
    .limit(CATALOG_SIZE)
  catalogCache = { at: now, ids: rows.map((r) => ({ ...r, locations: Number(r.locations) })) }
  return catalogCache.ids
}

/** Solo para los tests: vuelve a leer el catálogo de la base de datos. */
export function resetCatalogCache() {
  catalogCache = null
}

registerCacheReset(resetCatalogCache)

export async function capturedSpecies(userId: number): Promise<Map<string, Date>> {
  const rows = await db.select({ ref: adventureEvents.ref, createdAt: adventureEvents.createdAt }).from(adventureEvents)
    .where(and(eq(adventureEvents.userId, userId), eq(adventureEvents.kind, 'capture')))
    .orderBy(adventureEvents.id)
  const map = new Map<string, Date>()
  for (const row of rows) if (row.ref && !map.has(row.ref)) map.set(row.ref, row.createdAt)
  return map
}

export async function energy(userId: number, now = new Date()): Promise<Energy> {
  const [row] = await db.select({ used: sql<number>`count(*)::int` }).from(adventureEvents)
    .where(and(
      eq(adventureEvents.userId, userId), eq(adventureEvents.kind, 'capture'), eq(adventureEvents.day, localDay(now)),
      // Las capturas pagadas con semillas no gastan la energía diaria.
      sql`not exists (select 1 from adventure_events s where s.user_id = ${adventureEvents.userId} and s.kind = 'seed_spent' and s.ref = ${adventureEvents.ref})`,
    ))
  return { left: Math.max(0, DAILY_ENERGY - (row?.used ?? 0)), max: DAILY_ENERGY }
}

/** GET /aventura/catalogo — las 120 especies, cuáles tiene ya el jugador y su energía. */
export async function playerCatalog(userId: number, now = new Date()): Promise<{ species: CatalogEntry[]; photographed: PhotographedSpecies[]; captured: number; total: number; energy: Energy }> {
  const [catalog, captured] = await Promise.all([catalogSpecies(), capturedSpecies(userId)])
  const entries = catalog.map((s) => {
    const at = captured.get(String(s.speciesId))
    return { ...s, captured: at !== undefined, capturedAt: at ? at.toISOString() : null }
  })
  const done = new Set(entries.filter((e) => e.captured).map((e) => e.speciesId))
  return { species: entries, photographed: await photographedSpecies(userId, done), captured: done.size, total: entries.length, energy: await energy(userId, now) }
}

/** Especies fotografiadas que no salen como cazadas en el catálogo (una vez cada una). */
async function photographedSpecies(userId: number, captured: Set<number>): Promise<PhotographedSpecies[]> {
  const rows = await db.select({ ref: adventureEvents.ref }).from(adventureEvents)
    .where(and(eq(adventureEvents.userId, userId), eq(adventureEvents.kind, 'photo')))
    .orderBy(adventureEvents.id)
  // `ref` es el id de la especie o, si no está en el inventario, su nombre científico.
  const refs = [...new Set(rows.flatMap((r) => (r.ref ? [r.ref] : [])))]
  const ids = refs.filter((ref) => /^\d+$/.test(ref)).map(Number)
  const known = ids.length
    ? await db.select({ id: species.id, scientificName: species.scientificName }).from(species).where(inArray(species.id, ids))
    : []
  const names = new Map(known.map((s) => [String(s.id), s.scientificName]))
  return refs.flatMap<PhotographedSpecies>((ref) => {
    if (!/^\d+$/.test(ref)) return [{ speciesId: null, scientificName: ref }]
    const scientificName = names.get(ref)
    return scientificName && !captured.has(Number(ref)) ? [{ speciesId: Number(ref), scientificName }] : []
  })
}

function speciesId(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new CatalogError(400, 'speciesId debe ser un entero positivo')
  return value
}

/** Especie por id, o por el nombre científico que devuelve Pl@ntNet (sin autor, sin mayúsculas). */
async function resolveSpecies(body: Record<string, unknown>): Promise<number | null> {
  if (body.speciesId !== undefined) {
    const id = speciesId(body.speciesId)
    const [row] = await db.select({ id: species.id }).from(species).where(eq(species.id, id)).limit(1)
    if (!row) throw new CatalogError(404, 'No existe esa especie')
    return row.id
  }
  const name = body.scientificName
  if (typeof name !== 'string' || name.trim() === '' || name.length > 200) throw new CatalogError(400, 'Falta speciesId o scientificName')
  const key = matchKey(name)
  const [all, catalog] = await Promise.all([
    db.select({ id: species.id, scientificName: species.scientificName }).from(species).orderBy(species.id),
    catalogSpecies(),
  ])
  const inCatalog = new Set(catalog.map((s) => s.speciesId))
  const keys = [key, SAME_PLANT[key]].filter((k) => k !== undefined)
  const matches = keys.flatMap((k) => all.filter((row) => matchKey(row.scientificName) === k))
  // Primero la que esté en el catálogo de caza; si ninguna lo está, la del mismo nombre.
  return (matches.find((row) => inCatalog.has(row.id)) ?? matches[0])?.id ?? null
}

/**
 * POST /aventura/capturas — el jugador ha identificado una planta con la cámara.
 * La identificación la hace antes /plants/identify (Pl@ntNet); aquí solo se apunta.
 */
export async function capture(userId: number, body: Record<string, unknown>, now = new Date()): Promise<CaptureResult> {
  await requireProfile(userId)
  const id = await resolveSpecies(body)
  const ref = String(id)
  const result = async (status: CaptureStatus): Promise<CaptureResult> => {
    const photoRef = id === null ? String(body.scientificName).trim() : ref
    const { newAchievements, state } = await recordEvent(userId, { kind: 'photo', ref: photoRef, xp: 0 }, now)
    return { status, speciesId: id, xp: 0, newAchievements, energy: await energy(userId, now), state }
  }

  const catalog = await catalogSpecies()
  if (id === null || !catalog.some((s) => s.speciesId === id)) return result('fuera-del-catalogo')
  if ((await capturedSpecies(userId)).has(ref)) return result('ya-registrada')
  if ((await energy(userId, now)).left === 0) return result('sin-energia')

  const recorded = await recordEvent(userId, { kind: 'capture', ref, xp: EVENT_XP.capture }, now)
  return { status: 'registrada', speciesId: id, xp: recorded.xp, newAchievements: recorded.newAchievements, energy: await energy(userId, now), state: recorded.state }
}

/**
 * POST /aventura/caza — captura de la caza con semillas. El jugador ha crecido la planta en la zona
 * brillante y ha hecho la foto: `targetSpeciesId` es la especie del encuentro y la foto se identifica
 * antes con /plants/identify (`scientificName` o `speciesId`). Solo si coincide se gastan las semillas
 * (no la energía diaria); si no coincide no se pierde nada.
 */
export async function seedCapture(userId: number, body: Record<string, unknown>, now = new Date()): Promise<CaptureResult> {
  await requireProfile(userId)
  const target = speciesId(body.targetSpeciesId)
  const found = await resolveSpecies(body)
  const result = async (status: CaptureStatus, id: number | null = found): Promise<CaptureResult> => ({
    status, speciesId: id, xp: 0, newAchievements: [], energy: await energy(userId, now), state: await adventureState(userId, now),
  })

  const catalog = await catalogSpecies()
  if (!catalog.some((s) => s.speciesId === target)) return result('fuera-del-catalogo', target)
  if (found !== target) return result('no-coincide')
  const ref = String(target)
  if ((await capturedSpecies(userId)).has(ref)) return result('ya-registrada')
  const { seeds, unlocked } = (await adventureState(userId, now)).seeds
  if (!unlocked || seeds < SEEDS_PER_HUNT) return result('sin-semillas')

  await db.insert(adventureEvents).values({ userId, kind: 'seed_spent', ref, amount: SEEDS_PER_HUNT, xp: 0, day: localDay(now), createdAt: now })
  const recorded = await recordEvent(userId, { kind: 'capture', ref, xp: EVENT_XP.capture }, now)
  return { status: 'registrada', speciesId: target, xp: recorded.xp, newAchievements: recorded.newAchievements, energy: await energy(userId, now), state: recorded.state }
}

function coordinate(value: unknown, name: string, min: number, max: number): number {
  const number = typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(number) || number < min || number > max) throw new CatalogError(400, `${name} debe ser un número entre ${min} y ${max}`)
  return number
}

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad
  const dLon = (lon2 - lon1) * rad
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(a))
}

/**
 * GET /aventura/cerca?lat=&lon= — el ejemplar más cercano de una especie del catálogo que
 * el jugador aún no tiene, dentro de 300 m (el aviso «Hay una planta cerca»). null si no hay.
 */
export async function nearbyTarget(userId: number, query: Record<string, unknown>) {
  const lat = coordinate(query.lat, 'lat', -90, 90)
  const lon = coordinate(query.lon, 'lon', -180, 180)
  const [catalog, captured] = await Promise.all([catalogSpecies(), capturedSpecies(userId)])
  const wanted = catalog.filter((s) => !captured.has(String(s.speciesId)))
  if (wanted.length === 0) return { target: null }
  const dLat = NEARBY_RADIUS_METERS / 111_320
  const dLon = NEARBY_RADIUS_METERS / (111_320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)))
  const rows = await db
    .select({ id: plantLocations.id, speciesId: plantLocations.speciesId, latitude: plantLocations.latitude, longitude: plantLocations.longitude })
    .from(plantLocations)
    .where(and(
      inArray(plantLocations.speciesId, wanted.map((s) => s.speciesId)),
      gte(plantLocations.latitude, lat - dLat), lte(plantLocations.latitude, lat + dLat),
      gte(plantLocations.longitude, lon - dLon), lte(plantLocations.longitude, lon + dLon),
    ))
    .limit(500)
  let best: { row: (typeof rows)[number]; distance: number } | null = null
  for (const row of rows) {
    const distance = distanceMeters(lat, lon, row.latitude, row.longitude)
    if (distance <= NEARBY_RADIUS_METERS && (!best || distance < best.distance)) best = { row, distance }
  }
  if (!best || best.row.speciesId === null) return { target: null }
  const entry = wanted.find((s) => s.speciesId === best.row.speciesId)!
  return {
    target: {
      speciesId: entry.speciesId,
      scientificName: entry.scientificName,
      locationId: best.row.id,
      latitude: best.row.latitude,
      longitude: best.row.longitude,
      distanceMeters: Math.round(best.distance),
    },
  }
}
