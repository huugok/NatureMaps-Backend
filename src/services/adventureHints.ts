import { eq } from 'drizzle-orm'
import { db } from '../db/index.js'
import { adventureEvents, plantLocations } from '../db/schema.js'
import { CatalogError } from './catalogError.js'
import { adventureState, requireProfile } from './adventure.js'
import type { AdventureState } from './adventure.js'
import { capturedSpecies, catalogSpecies } from './adventureCaptures.js'
import { localDay } from './adventureRules.js'

// Pistas con semillas: las semillas también se gastan en saber dónde encontrar una planta difícil.
// Tres niveles, de más barata a más cara. No dan la captura: hay que ir, lanzar las semillas de la caza y hacer la foto.

export const HINT_LEVELS = ['direccion', 'zona', 'exacta'] as const
export type HintLevel = (typeof HINT_LEVELS)[number]
export const HINT_COST: Record<HintLevel, number> = { direccion: 1, zona: 2, exacta: 4 }
/** Lado de la cuadrícula de la zona aproximada (~200 m) y su radio. */
const ZONE_GRID_DEGREES = 0.002
const ZONE_RADIUS_METERS = 250

export interface Hint {
  level: HintLevel
  speciesId: number
  cost: number
  /** Rumbo en grados (0 = norte) y distancia redondeada a 100 m hasta el ejemplar más cercano. */
  bearing?: number
  distanceMeters?: number
  /** Centro y radio de la zona donde buscar. */
  zone?: { latitude: number; longitude: number; radiusMeters: number }
  /** Ubicación exacta. */
  exact?: { latitude: number; longitude: number }
}

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad
  const dLon = (lon2 - lon1) * rad
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(a))
}

function bearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180
  const dLon = (lon2 - lon1) * rad
  const y = Math.sin(dLon) * Math.cos(lat2 * rad)
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos(dLon)
  return Math.round(((Math.atan2(y, x) / rad) + 360) % 360)
}

function coordinate(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new CatalogError(400, `${name} debe ser un número entre ${min} y ${max}`)
  return value
}

/**
 * POST /aventura/pistas — compra una pista sobre una especie del catálogo sin cazar. `latitude` y `longitude` (donde
 * está la jugadora) hacen falta para la dirección. Se cobra con un evento `seed_spent` y se devuelve el estado.
 */
export async function buyHint(userId: number, body: Record<string, unknown>, now = new Date()): Promise<{ hint: Hint; state: AdventureState }> {
  await requireProfile(userId)
  const level = body.level as HintLevel
  if (!HINT_LEVELS.includes(level)) throw new CatalogError(400, 'level debe ser direccion, zona o exacta')
  const id = body.speciesId
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new CatalogError(400, 'speciesId debe ser un entero positivo')
  const here = level === 'direccion'
    ? { latitude: coordinate(body.latitude, 'latitude', -90, 90), longitude: coordinate(body.longitude, 'longitude', -180, 180) }
    : null

  const [catalog, captured] = await Promise.all([catalogSpecies(), capturedSpecies(userId)])
  if (!catalog.some((s) => s.speciesId === id)) throw new CatalogError(404, 'Esa especie no está en el catálogo del juego')
  if (captured.has(String(id))) throw new CatalogError(409, 'Ya has cazado esa especie')

  const cost = HINT_COST[level]
  const { seeds } = (await adventureState(userId, now)).seeds
  if (seeds < cost) throw new CatalogError(409, `Necesitas ${cost} semillas para esta pista`)

  const places = await db.select({ latitude: plantLocations.latitude, longitude: plantLocations.longitude })
    .from(plantLocations).where(eq(plantLocations.speciesId, id)).limit(2000)
  if (places.length === 0) throw new CatalogError(404, 'No hay ubicaciones de esa especie')
  const first = places[0]!
  const origin = here ?? { latitude: first.latitude, longitude: first.longitude }
  const nearest = places.reduce((best, p) => {
    const d = distanceMeters(origin.latitude, origin.longitude, p.latitude, p.longitude)
    return !best || d < best.d ? { p, d } : best
  }, null as { p: { latitude: number; longitude: number }; d: number } | null)!

  const hint: Hint = { level, speciesId: id, cost }
  if (level === 'direccion' && here) {
    hint.bearing = bearing(here.latitude, here.longitude, nearest.p.latitude, nearest.p.longitude)
    hint.distanceMeters = Math.max(100, Math.round(nearest.d / 100) * 100)
  } else if (level === 'zona') {
    hint.zone = {
      latitude: Math.round(nearest.p.latitude / ZONE_GRID_DEGREES) * ZONE_GRID_DEGREES,
      longitude: Math.round(nearest.p.longitude / ZONE_GRID_DEGREES) * ZONE_GRID_DEGREES,
      radiusMeters: ZONE_RADIUS_METERS,
    }
  } else {
    hint.exact = { latitude: nearest.p.latitude, longitude: nearest.p.longitude }
  }

  await db.insert(adventureEvents).values({ userId, kind: 'seed_spent', ref: `pista:${id}:${level}`, amount: cost, xp: 0, day: localDay(now), createdAt: now })
  return { hint, state: await adventureState(userId, now) }
}
