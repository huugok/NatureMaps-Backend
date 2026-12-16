import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { db } from '../db/index.js'
import { getDataSource } from './dataSources.js'
import { getSpecies } from './speciesCatalog.js'
import { createTtlCache } from './ttlCache.js'

const TREE_TTL_MS = 30 * 60_000
const listTreesCache = createTtlCache<{ total: number, returned: number, limit: number, offset: number, language: string, nextOffset: number | null, trees: ReturnType<typeof publicTree>[] }>(TREE_TTL_MS, 100)
const getTreeCache = createTtlCache<Awaited<ReturnType<typeof loadTree>>>(TREE_TTL_MS, 500)
const nearbyTreesCache = createTtlCache<{ total: number, trees: ReturnType<typeof publicTree>[] }>(TREE_TTL_MS, 300)
const groupPlantsCache = createTtlCache<{ groupSlug: string, total: number, returned: number, limit: number, offset: number, language: string, nextOffset: number | null, plants: ReturnType<typeof publicTree>[] } | null>(TREE_TTL_MS, 200)

type TreeRow = {
  id: number; speciesId: number | null; scientificName: string | null
  reportedScientificName: string | null; commonName: string | null
  commonNameLanguage: string | null; latitude: number; longitude: number
  source: string; externalId: string
  /** Zona verde que contiene el ejemplar (NM-08); null en arbolado viario. */
  greenAreaId: number | null
}

// Order for the lateral common-name join: requested language first (with any
// regional variant), then the fallbacks the catalog uses everywhere.
function nameLanguageOrder(language: string) {
  const languages = [...new Set([language, language.split('-')[0] ?? language, 'es', 'ca', 'en'])]
  return sql`array[${sql.join(languages.map((lang) => sql`${lang}::text`), sql`, `)}]`
}

function selectTrees(language: string, condition: SQL, limit: number, offset: number, detail = false) {
  const languageOrder = nameLanguageOrder(language)
  return db.execute<TreeRow>(sql`
    select p.id, p.species_id as "speciesId", s.scientific_name as "scientificName",
      p.reported_scientific_name as "reportedScientificName", n.name as "commonName",
      n.language as "commonNameLanguage", p.latitude, p.longitude, p.source, p.external_id as "externalId",
      p.green_area_id as "greenAreaId"
      ${detail ? sql`, p.district, p.neighborhood, p.source_url as "sourceUrl", p.imported_at as "importedAt",
        (select coalesce(jsonb_agg(jsonb_build_object('language', language, 'name', name) order by language), '[]'::jsonb)
         from plant_names where plant_location_id = p.id) as names` : sql``}
    from plant_locations p left join species s on s.id = p.species_id
    left join lateral (
      select name, language from plant_names where plant_location_id = p.id and language = any(${languageOrder})
      order by array_position(${languageOrder}, language) limit 1
    ) n on true
    where ${condition} order by p.id limit ${limit} offset ${offset}
  `)
}

function publicTree(row: TreeRow) {
  return { ...row, displayName: row.commonName ?? row.scientificName ?? row.reportedScientificName ?? 'Planta sin identificar' }
}

export function listTrees(limit: number, offset: number, language: string) {
  return listTreesCache.getOrLoad(`${limit}:${offset}:${language}`, async () => {
    const [result, count] = await Promise.all([
      selectTrees(language, sql`true`, limit, offset),
      db.execute<{ total: number }>(sql`select count(*)::int as total from plant_locations`),
    ])
    const total = count.rows[0]?.total ?? 0
    const trees = result.rows.map(publicTree)
    return { total, returned: trees.length, limit, offset, language,
      nextOffset: offset + trees.length < total ? offset + trees.length : null, trees }
  })
}

async function loadTree(id: number, language: string) {
  const row = (await selectTrees(language, sql`p.id = ${id}`, 1, 0, true)).rows[0]
  if (!row) return null
  // dataSource: organismo, licencia, atribución, logo y fecha de descarga para mostrar en la ficha.
  // Es null si esa fuente aún no se ha registrado (se registra en la primera importación).
  return { ...publicTree(row), dataSource: await getDataSource(row.source),
    species: row.speciesId ? await getSpecies(row.speciesId, language) : null }
}

export function getTree(id: number, language: string) {
  return getTreeCache.getOrLoad(`${id}:${language}`, () => loadTree(id, language))
}

// Straight-line (great-circle) distance in meters between the given point and
// each row. Plain math, no Postgres extension needed. `p` is plant_locations.
function distanceMeters(latitude: number, longitude: number) {
  return sql`6371000 * 2 * asin(sqrt(
    power(sin(radians(p.latitude - ${latitude}::double precision) / 2), 2)
    + cos(radians(${latitude}::double precision)) * cos(radians(p.latitude))
      * power(sin(radians(p.longitude - ${longitude}::double precision) / 2), 2)
  ))`
}

// Plants around a point, closest first. The bounding box makes the coordinate
// index usable; the exact distance filter keeps only the circle inside it.
export async function listNearbyTrees(
  latitude: number,
  longitude: number,
  radius: number,
  limit: number | null,
  language: string,
  offset = 0,
) {
  // Redondeo a 4 decimales (~11 m) para compartir consulta entre peticiones cercanas.
  const key = `${latitude.toFixed(4)}:${longitude.toFixed(4)}:${radius}:${limit ?? 'all'}:${offset}:${language}`
  const hit = await nearbyTreesCache.getOrLoad(key, async () => {
    const metersPerDegree = 111_320
    const cosLatitude = Math.max(Math.cos((latitude * Math.PI) / 180), 0.01)
    const distance = distanceMeters(latitude, longitude)
    const result = await db.execute<TreeRow & { distance: number, total: string | number }>(sql`
      select p.id, p.species_id as "speciesId", s.scientific_name as "scientificName",
        p.reported_scientific_name as "reportedScientificName", n.name as "commonName",
        n.language as "commonNameLanguage", p.latitude, p.longitude, p.source, p.external_id as "externalId",
        p.green_area_id as "greenAreaId", round(${distance}::numeric)::int as distance,
        count(*) over () as "total"
      from plant_locations p left join species s on s.id = p.species_id
      left join lateral (
        select name, language from plant_names where plant_location_id = p.id and language = any(${nameLanguageOrder(language)})
        order by array_position(${nameLanguageOrder(language)}, language) limit 1
      ) n on true
      where p.latitude between ${latitude - radius / metersPerDegree} and ${latitude + radius / metersPerDegree}
        and p.longitude between ${longitude - radius / (metersPerDegree * cosLatitude)} and ${longitude + radius / (metersPerDegree * cosLatitude)}
        and ${distance} <= ${radius}::double precision
      order by ${distance} asc
      ${limit === null ? sql`` : sql`limit ${limit} offset ${offset}`}
    `)
    const trees = result.rows.map(publicTree)
    return { total: Number(result.rows[0]?.total ?? trees.length), trees }
  })
  return {
    center: { latitude, longitude }, radius, returned: hit.trees.length,
    total: hit.total, limit, language, trees: hit.trees,
  }
}

/**
 * Todos los ejemplares de una zona verde (todos los polígonos de su grupo), paginados.
 * Es lo que descarga el modo sin conexión (NM-08 descarga offline): a diferencia de
 * `listNearbyTrees`, no tiene tope de 1000 ni depende de un centro y un radio.
 * Devuelve null si la zona no existe.
 */
export function listGroupPlants(groupSlug: string, limit: number, offset: number, language: string) {
  return groupPlantsCache.getOrLoad(`${groupSlug}:${limit}:${offset}:${language}`, async () => {
    const exists = await db.execute<{ id: number }>(sql`select id from green_areas where group_slug = ${groupSlug} limit 1`)
    if (exists.rows.length === 0) return null
    const condition = sql`p.green_area_id in (select id from green_areas where group_slug = ${groupSlug})`
    const [result, count] = await Promise.all([
      selectTrees(language, condition, limit, offset),
      db.execute<{ total: number }>(sql`select count(*)::int as total from plant_locations p where ${condition}`),
    ])
    const total = Number(count.rows[0]?.total ?? 0)
    const plants = result.rows.map(publicTree)
    return { groupSlug, total, returned: plants.length, limit, offset, language,
      nextOffset: offset + plants.length < total ? offset + plants.length : null, plants }
  })
}
