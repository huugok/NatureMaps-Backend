import { sql } from 'drizzle-orm'
import { CatalogError } from './catalogError.js'
import { db } from '../db/index.js'
import { routeChain, type RouteShape } from './routeGenerator.js'
import type { SessionUser } from './auth.js'
import type { RoutePoint, RouteStop } from '../db/schema.js'
import { createTtlCache } from './ttlCache.js'

const ROUTE_TTL_MS = 15 * 60_000
const speciesImagesCache = createTtlCache<{ speciesImageById: Map<number, string>; fallbackPool: string[] }>(60 * 60_000, 1)
const routeListCache = createTtlCache<{ total: number; routes: ReturnType<typeof routeSummary>[] }>(ROUTE_TTL_MS, 100)
const routeByIdCache = createTtlCache<ReturnType<typeof routeDetail> | null>(ROUTE_TTL_MS, 200)

function invalidateRouteCaches(id?: number) {
  routeListCache.clear()
  if (id !== undefined) routeByIdCache.delete(String(id))
  else routeByIdCache.clear()
}

function getSpeciesImageIndex() {
  return speciesImagesCache.getOrLoad('all', async () => {
    const speciesResult = await db.execute<{ speciesId: number; imageUrl: string }>(sql`
      select species_id as "speciesId", image_url as "imageUrl"
      from species_enrichments
      where image_url is not null
      order by species_id,
        case source when 'WIKIPEDIA' then 0 else 1 end,
        case language when 'es' then 0 when 'ca' then 1 when 'en' then 2 else 3 end,
        id
    `)
    const speciesImageById = new Map<number, string>()
    const fallbackPool: string[] = []
    const seenFallback = new Set<string>()
    for (const entry of speciesResult.rows) {
      if (!speciesImageById.has(entry.speciesId)) speciesImageById.set(entry.speciesId, entry.imageUrl)
      if (!seenFallback.has(entry.imageUrl)) {
        seenFallback.add(entry.imageUrl)
        fallbackPool.push(entry.imageUrl)
      }
    }
    return { speciesImageById, fallbackPool }
  })
}

// Lectura del catálogo de rutas predefinidas. El listado es ligero (sin la
// geometría, que puede pesar cientos de KB) y el detalle la trae entera para
// que la ficha pinte el recorrido sin segunda petición.

const MAX_STOPS = 25
const SAME_COORD_EPS = 1e-6
const SYSTEM_USER_ID = 1

type RouteRow = {
  id: number
  name: string
  theme: string
  shape: string
  lengthCategory: string
  distanceMeters: number
  durationSeconds: number
  startLatitude: number
  startLongitude: number
  description: string
  stops: RouteStop[]
  path: RoutePoint[] | null
  stopsCount: number
  userId: number
  origin: string
}

// El driver entrega el jsonb ya parseado, así que se usa tal cual.

async function resolveRouteImages(rows: RouteRow[]): Promise<Map<number, string | null>> {
  if (rows.length === 0) return new Map()
  const poiIds = [...new Set(
    rows.flatMap((row) => row.stops)
      .filter((stop) => stop.kind === 'poi' && typeof stop.id === 'number')
      .map((stop) => stop.id),
  )]

  const [{ speciesImageById, fallbackPool }, poiResult] = await Promise.all([
    getSpeciesImageIndex(),
    poiIds.length > 0
      ? db.execute<{ id: number; imageUrl: string }>(sql`
          select id, image_url as "imageUrl"
          from pois
          where id in (${sql.join(poiIds.map((id) => sql`${id}`), sql`, `)})
            and image_url is not null
        `)
      : Promise.resolve({ rows: [] as Array<{ id: number; imageUrl: string }> }),
  ])

  const poiImageById = new Map<number, string>()
  for (const entry of poiResult.rows) poiImageById.set(entry.id, entry.imageUrl)

  const resolved = new Map<number, string | null>()
  for (const row of rows) {
    let imageUrl: string | null = null
    for (const stop of row.stops) {
      if (stop.kind === 'planta' && stop.speciesId !== null) {
        const found = speciesImageById.get(stop.speciesId)
        if (found) {
          imageUrl = found
          break
        }
      }
    }
    if (!imageUrl) {
      for (const stop of row.stops) {
        if (stop.kind === 'poi') {
          const found = poiImageById.get(stop.id)
          if (found) {
            imageUrl = found
            break
          }
        }
      }
    }
    if (!imageUrl && fallbackPool.length > 0) {
      imageUrl = fallbackPool[Math.abs(row.id) % fallbackPool.length]!
    }
    resolved.set(row.id, imageUrl)
  }
  return resolved
}

function routeSummary(row: RouteRow, imageUrl: string | null = null) {
  return {
    id: row.id,
    name: row.name,
    theme: row.theme,
    shape: row.shape,
    lengthCategory: row.lengthCategory,
    distanceMeters: row.distanceMeters,
    durationSeconds: row.durationSeconds,
    start: { latitude: row.startLatitude, longitude: row.startLongitude },
    description: row.description,
    stopsCount: row.stopsCount,
    userId: row.userId,
    origin: row.origin,
    imageUrl,
  }
}

function routeDetail(row: RouteRow, imageUrl: string | null = null) {
  return {
    ...routeSummary(row, imageUrl),
    stops: row.stops,
    path: row.path ?? [],
  }
}

function isVisibleTo(route: { origin: string; userId: number }, viewer?: SessionUser | null): boolean {
  if (route.origin !== 'Usuario') return true
  return viewer?.kind === 'user' && (route.userId === viewer.id || viewer.isAdmin)
}

function findRouteById(id: number) {
  return routeByIdCache.getOrLoad(String(id), async () => {
    const row = (await db.execute<RouteRow>(sql`
      select id, name, theme, shape, length_category as "lengthCategory",
        distance_meters as "distanceMeters", duration_seconds as "durationSeconds",
        start_latitude as "startLatitude", start_longitude as "startLongitude",
        description, stops, path,
        jsonb_array_length(stops)::int as "stopsCount",
        user_id as "userId", origen as origin
      from routes where id = ${id} limit 1
    `)).rows[0]
    if (!row) return null
    const images = await resolveRouteImages([row])
    return routeDetail(row, images.get(row.id) ?? null)
  })
}

export function listRoutes(viewer?: SessionUser | null) {
  const scopeKey = viewer?.kind === 'user' && viewer.isAdmin
    ? 'admin'
    : viewer?.kind === 'user'
      ? `user:${viewer.id}`
      : 'anon'
  return routeListCache.getOrLoad(scopeKey, async () => {
    const where = viewer?.kind === 'user' && viewer.isAdmin
      ? sql``
      : viewer?.kind === 'user'
        ? sql`where origen <> 'Usuario' or user_id = ${viewer.id}`
        : sql`where origen <> 'Usuario'`
    const result = await db.execute<RouteRow>(sql`
      select id, name, theme, shape, length_category as "lengthCategory",
        distance_meters as "distanceMeters", duration_seconds as "durationSeconds",
        start_latitude as "startLatitude", start_longitude as "startLongitude",
        description, stops, null::jsonb as path,
        jsonb_array_length(stops)::int as "stopsCount",
        user_id as "userId", origen as origin
      from routes ${where} order by distance_meters asc
    `)
    const images = await resolveRouteImages(result.rows)
    return { total: result.rows.length, routes: result.rows.map((row) => routeSummary(row, images.get(row.id) ?? null)) }
  })
}

export async function getRoute(id: number, viewer?: SessionUser | null) {
  const route = await findRouteById(id)
  return route && isVisibleTo(route, viewer) ? route : null
}

/** Tipos aceptados para crear o modificar una ruta propia. */
export type RouteUpdate = {
  name: string
  theme: string
  description: string
  stops: RouteStop[]
  shape?: RouteShape
}

function categoryFor(meters: number): string {
  if (meters < 4000) return 'corta'
  if (meters < 8000) return 'media'
  return 'larga'
}

/** Validación de dominio y permisos: el controlador solo parsea y responde. */
function validateChanges(changes: RouteUpdate) {
  if (typeof changes?.name !== 'string' || !changes.name.trim()) throw new CatalogError(400, 'El nombre es obligatorio')
  if (typeof changes?.theme !== 'string' || !['botanica', 'cultural', 'mixta', 'sponsor'].includes(changes.theme)) {
    throw new CatalogError(400, 'Tema no válido')
  }
  if (changes.shape !== undefined && (typeof changes.shape !== 'string' || !['circular', 'lineal'].includes(changes.shape))) {
    throw new CatalogError(400, 'Forma no válida')
  }
  if (typeof changes?.description !== 'string' || !changes.description.trim()) {
    throw new CatalogError(400, 'La descripción es obligatoria')
  }
  if (!Array.isArray(changes?.stops) || changes.stops.length < 2) {
    throw new CatalogError(400, 'La ruta necesita al menos dos paradas')
  }
  if (changes.stops.length > MAX_STOPS) {
    throw new CatalogError(400, `La ruta puede tener como máximo ${MAX_STOPS} paradas`)
  }
  const kinds = ['planta', 'poi', 'sponsor']
  for (let i = 0; i < changes.stops.length; i++) {
    const stop = changes.stops[i]!
    if (typeof stop !== 'object' || stop === null || !kinds.includes(stop.kind)
      || typeof stop.id !== 'number' || !Number.isFinite(stop.id)
      || typeof stop.name !== 'string' || !stop.name.trim()
      || typeof stop.latitude !== 'number' || !Number.isFinite(stop.latitude) || stop.latitude < -90 || stop.latitude > 90
      || typeof stop.longitude !== 'number' || !Number.isFinite(stop.longitude) || stop.longitude < -180 || stop.longitude > 180
      || (stop.speciesId !== null && (typeof stop.speciesId !== 'number' || !Number.isFinite(stop.speciesId)))) {
      throw new CatalogError(400, 'Parada no válida: kind, id, name, latitude/longitude y speciesId')
    }
    if (i > 0) {
      const prev = changes.stops[i - 1]!
      if (Math.abs(stop.latitude - prev.latitude) < SAME_COORD_EPS && Math.abs(stop.longitude - prev.longitude) < SAME_COORD_EPS) {
        throw new CatalogError(400, 'Dos paradas consecutivas no pueden tener las mismas coordenadas')
      }
    }
  }
}

function isUniqueViolation(error: unknown): boolean {
  const err = error as { code?: string; cause?: { code?: string } } | null
  return err?.code === '23505' || err?.cause?.code === '23505'
}

async function editableRoute(id: number, user: SessionUser) {
  const route = await findRouteById(id)
  if (!route) throw new CatalogError(404, 'Ruta no encontrada')
  if (user.kind !== 'user') throw new CatalogError(403, 'Solo cuentas de usuario pueden gestionar rutas')
  if (route.userId === SYSTEM_USER_ID) {
    if (!user.isAdmin) throw new CatalogError(403, 'Solo un administrador puede modificar rutas del catálogo')
    return route
  }
  if (route.userId !== user.id && !user.isAdmin) {
    throw new CatalogError(403, 'Solo el autor o un administrador puede modificar esta ruta')
  }
  return route
}

function waypointsFor(stops: RouteStop[], shape: RouteShape): RoutePoint[] {
  const coords = stops.map((stop) => ({ latitude: stop.latitude, longitude: stop.longitude }))
  if (shape !== 'circular') return coords
  const first = coords[0]!
  const last = coords[coords.length - 1]!
  const alreadyClosed = Math.abs(last.latitude - first.latitude) < SAME_COORD_EPS
    && Math.abs(last.longitude - first.longitude) < SAME_COORD_EPS
  return alreadyClosed ? coords : [...coords, first]
}

/** Crea una ruta (lineal o circular) con propietario real y calcula el trazado con Valhalla. */
export async function createRoute(changes: RouteUpdate, user: SessionUser) {
  if (user.kind !== 'user') throw new CatalogError(403, 'Solo cuentas de usuario pueden crear rutas')
  validateChanges(changes)
  const name = changes.name.trim()
  const duplicate = await db.execute<{ id: number }>(sql`select id from routes where name = ${name} limit 1`)
  if (duplicate.rows.length > 0) throw new CatalogError(409, 'Ya existe una ruta con ese nombre')

  const shape: RouteShape = changes.shape ?? 'lineal'
  const routed = await routeChain(waypointsFor(changes.stops, shape))
  const first = changes.stops[0]!
  const distanceMeters = Math.max(1, routed.distanceMeters)
  const durationSeconds = Math.max(1, routed.durationSeconds)
  const inserted = await db.execute<{ id: number }>(sql`
    insert into routes (
      name, theme, shape, length_category, distance_meters, duration_seconds,
      start_latitude, start_longitude, description, stops, path, user_id, origen
    ) values (
      ${name}, ${changes.theme}, ${shape}, ${categoryFor(distanceMeters)},
      ${distanceMeters}, ${durationSeconds}, ${first.latitude}, ${first.longitude},
      ${changes.description.trim()}, ${JSON.stringify(changes.stops)}::jsonb,
      ${JSON.stringify(routed.path)}::jsonb, ${user.id}, 'Usuario'
    )
    on conflict (name) do nothing
    returning id
  `)
  const createdId = inserted.rows[0]?.id
  if (!createdId) throw new CatalogError(409, 'Ya existe una ruta con ese nombre')
  invalidateRouteCaches(createdId)
  return (await findRouteById(createdId))!
}

/** Guarda los cambios de una ruta: nombre, tema, forma y paradas. El recorrido se
 *  recalcula con Valhalla para que el mapa refleje exactamente lo editable. */
export async function updateRoute(id: number, changes: RouteUpdate, user: SessionUser) {
  const existing = await editableRoute(id, user)
  validateChanges(changes)
  const trimmedName = changes.name.trim()
  if (trimmedName !== existing.name) {
    const duplicate = await db.execute<{ id: number }>(sql`select id from routes where name = ${trimmedName} and id <> ${id} limit 1`)
    if (duplicate.rows.length > 0) throw new CatalogError(409, 'Ya existe una ruta con ese nombre')
  }

  const first = changes.stops[0]!
  const shape: RouteShape = changes.shape ?? (existing.shape as RouteShape)
  // Circular cierra anillo (1ª parada al final); lineal NO.
  const routed = await routeChain(waypointsFor(changes.stops, shape))
  const distanceMeters = Math.max(1, routed.distanceMeters)
  const durationSeconds = Math.max(1, routed.durationSeconds)
  try {
    await db.execute(sql`
      update routes set
        name = ${trimmedName}, theme = ${changes.theme}, shape = ${shape},
        description = ${changes.description.trim()},
        stops = ${JSON.stringify(changes.stops)}::jsonb,
        path = ${JSON.stringify(routed.path)}::jsonb,
        distance_meters = ${distanceMeters}, duration_seconds = ${durationSeconds},
        start_latitude = ${first.latitude}, start_longitude = ${first.longitude},
        length_category = ${categoryFor(distanceMeters)}, generated_at = now()
      where id = ${id}
    `)
  } catch (error) {
    if (isUniqueViolation(error)) throw new CatalogError(409, 'Ya existe una ruta con ese nombre')
    throw error
  }
  invalidateRouteCaches(id)
  return (await findRouteById(id))!
}

/** Borrado permanente de una ruta (solo el autor o un administrador). */
export async function deleteRoute(id: number, user: SessionUser): Promise<void> {
  await editableRoute(id, user)
  await db.execute(sql`delete from routes where id = ${id}`)
  invalidateRouteCaches(id)
}

/** Tramo de acceso desde la ubicación actual hasta el inicio de la ruta.
 *  No modifica el recorrido guardado: solo devuelve la polilínea de entrada. */
export async function routeAccess(id: number, from: { latitude: number, longitude: number }, viewer?: SessionUser | null) {
  const route = await getRoute(id, viewer)
  if (!route || route.stops.length === 0) return null
  const first = route.stops[0]
  if (!first) return null
  const routed = await routeChain([
    { latitude: from.latitude, longitude: from.longitude },
    { latitude: first.latitude, longitude: first.longitude },
  ])
  return {
    path: routed.path,
    distanceMeters: routed.distanceMeters,
    durationSeconds: routed.durationSeconds,
    start: { latitude: first.latitude, longitude: first.longitude },
  }
}
