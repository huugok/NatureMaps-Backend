import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { adventureEvents } from '../db/schema.js'
import { SEEDS_PER_ROUTE_FIND, localDay } from './adventureRules.js'
import { capturedSpecies, catalogSpecies } from './adventureCaptures.js'
import { adventureState, awardPack, requireProfile } from './adventure.js'
import type { AdventureState } from './adventure.js'

// Rutas de descubrimiento del modo aventura: cinco paseos por Valencia con cinco plantas cada uno.
// Las plantas son especies del catálogo de caza (las 120 con más ejemplares en el inventario del
// ayuntamiento) y cada una tiene ejemplares reales junto al punto de inicio, así que se pueden
// encontrar caminando. Completar una ruta (cazar sus cinco plantas) da un sobre de semillas.

export interface DiscoveryRouteDefinition {
  id: string
  start: { latitude: number; longitude: number }
  /** Nombres científicos del inventario, en el orden sugerido del paseo. */
  species: [string, string, string, string, string]
}

export const DISCOVERY_ROUTES: DiscoveryRouteDefinition[] = [
  { id: 'casco-antiguo', start: { latitude: 39.4699, longitude: -0.3763 },
    species: ['Citrus aurantium', 'Phoenix dactylifera', 'Olea europaea', 'Punica granatum', 'Cercis siliquastrum'] },
  { id: 'jardin-del-turia', start: { latitude: 39.4800, longitude: -0.3680 },
    species: ['Celtis australis', 'Phoenix canariensis', 'Acer negundo', 'Cupressus sempervirens', 'Styphnolobium japonicum'] },
  { id: 'ciudad-de-las-artes', start: { latitude: 39.4548, longitude: -0.3534 },
    species: ['Pyrus calleryana', 'Washingtonia robusta', 'Chamaerops humilis', 'Brachychiton populneus', 'Jacaranda mimosifolia'] },
  { id: 'malvarrosa', start: { latitude: 39.4780, longitude: -0.3240 },
    species: ['Tamarix gallica', 'Trachycarpus fortunei', 'Nerium oleander', 'Morus alba', 'Washingtonia filifera'] },
  { id: 'jardin-botanico', start: { latitude: 39.4795, longitude: -0.3870 },
    species: ['Populus alba', 'Laurus nobilis', 'Quercus ilex', 'Pinus halepensis', 'Fraxinus angustifolia'] },
]

export interface DiscoveryStop {
  speciesId: number
  scientificName: string
  captured: boolean
  /** Ejemplar más cercano al inicio de la ruta (para «Ver en el mapa»); null si no hay. */
  locationId: number | null
  latitude: number | null
  longitude: number | null
}

export interface DiscoveryRoute {
  id: string
  start: { latitude: number; longitude: number }
  stops: DiscoveryStop[]
  captured: number
  total: number
  completed: boolean
}

function normalize(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Ids de especie por nombre científico normalizado (una sola consulta para las 25 plantas). */
async function speciesByName(): Promise<Map<string, number>> {
  const names = DISCOVERY_ROUTES.flatMap((r) => r.species.map(normalize))
  const rows = await db.execute<{ id: number; name: string }>(sql`
    select distinct on (lower(regexp_replace(trim(scientific_name), '\\s+', ' ', 'g'))) id,
      lower(regexp_replace(trim(scientific_name), '\\s+', ' ', 'g')) as name
    from species
    where lower(regexp_replace(trim(scientific_name), '\\s+', ' ', 'g')) in (${sql.join(names.map((n) => sql`${n}`), sql`, `)})
    order by lower(regexp_replace(trim(scientific_name), '\\s+', ' ', 'g')), id`)
  return new Map(rows.rows.map((r) => [r.name, Number(r.id)]))
}

async function nearest(speciesId: number, start: { latitude: number; longitude: number }): Promise<{ id: number; latitude: number; longitude: number } | null> {
  const rows = await db.execute<{ id: number; latitude: number; longitude: number }>(sql`
    select id, latitude, longitude from plant_locations where species_id = ${speciesId}
    order by (latitude - ${start.latitude}) ^ 2 + ((longitude - ${start.longitude}) * 0.77) ^ 2 limit 1`)
  const row = rows.rows[0]
  return row ? { id: Number(row.id), latitude: Number(row.latitude), longitude: Number(row.longitude) } : null
}

/** Rutas de descubrimiento con el progreso del jugador. Las especies fuera de catálogo no cuentan. */
export async function discoveryRoutes(userId: number): Promise<DiscoveryRoute[]> {
  await requireProfile(userId)
  const [ids, owned, catalog] = await Promise.all([speciesByName(), capturedSpecies(userId), catalogSpecies()])
  const inCatalog = new Set(catalog.map((s) => s.speciesId))
  const routes: DiscoveryRoute[] = []
  for (const def of DISCOVERY_ROUTES) {
    const stops: DiscoveryStop[] = []
    for (const scientificName of def.species) {
      const speciesId = ids.get(normalize(scientificName))
      if (speciesId === undefined || !inCatalog.has(speciesId)) continue
      const place = await nearest(speciesId, def.start)
      stops.push({ speciesId, scientificName, captured: owned.has(String(speciesId)), locationId: place?.id ?? null, latitude: place?.latitude ?? null, longitude: place?.longitude ?? null })
    }
    const captured = stops.filter((s) => s.captured).length
    routes.push({ id: def.id, start: def.start, stops, captured, total: stops.length, completed: stops.length > 0 && captured === stops.length })
  }
  return routes
}

/**
 * Da un sobre por cada ruta completada que aún no lo tenga (una sola vez por ruta) y devuelve el
 * estado actualizado junto a las rutas que acaban de dar sobre.
 */
export async function awardRoutePacks(userId: number, now = new Date()): Promise<{ routes: string[]; state: AdventureState }> {
  const done = (await discoveryRoutes(userId)).filter((r) => r.completed)
  const given: string[] = []
  for (const route of done) if (await awardPack(userId, `ruta-descubrimiento:${route.id}`, now)) given.push(route.id)
  return { routes: given, state: await adventureState(userId, now) }
}

/**
 * Regala una bolsita de SEEDS_PER_ROUTE_FIND semillas la primera vez que el jugador encuentra una planta
 * de una ruta de descubrimiento, para que nadie se quede sin poder jugar. Devuelve las semillas
 * regaladas (0 si la planta no es de ninguna ruta o ya la había regalado).
 */
export async function awardRouteSeeds(userId: number, speciesId: number | null, now = new Date()): Promise<number> {
  if (speciesId === null) return 0
  const ids = await speciesByName()
  const onRoute = DISCOVERY_ROUTES.some((r) => r.species.some((name) => ids.get(normalize(name)) === speciesId))
  if (!onRoute) return 0
  const ref = `bolsita:${speciesId}`
  const [existing] = await db.select({ id: adventureEvents.id }).from(adventureEvents)
    .where(and(eq(adventureEvents.userId, userId), eq(adventureEvents.kind, 'seed_gift'), eq(adventureEvents.ref, ref))).limit(1)
  if (existing) return 0
  await db.insert(adventureEvents).values({ userId, kind: 'seed_gift', ref, amount: SEEDS_PER_ROUTE_FIND, xp: 0, day: localDay(now), createdAt: now })
  return SEEDS_PER_ROUTE_FIND
}
