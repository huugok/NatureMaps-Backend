import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { db } from '../db/index.js'
import { greenAreasForSpecies } from './greenAreaCatalog.js'
import { createTtlCache } from './ttlCache.js'

function selectSpecies(condition: SQL, limit: number, offset: number, language: string) {
  const languages = [...new Set([language, language.split('-')[0] ?? language, 'es', 'ca', 'en'])]
  const order = sql`array[${sql.join(languages.map((lang) => sql`${lang}::text`), sql`, `)}]`
  return db.execute(sql`
    select s.id, s.scientific_name as "scientificName",
      coalesce((select jsonb_agg(distinct jsonb_build_object('name', n.name, 'language', n.language))
        from plant_names n join plant_locations p on p.id = n.plant_location_id
        where p.species_id = s.id), '[]'::jsonb) as names,
      e.description, e.extract as "culturalExtract", e.language as "wikipediaLang",
      e.source_url as "wikipediaUrl", e.wikidata_id as "wikidataId", e.image_url as "imageUrl",
      e.source, e.fetched_at as "fetchedAt",
      coalesce(p.description, e.extract, e.description) as content,
      case when p.id is not null then jsonb_build_object(
        'language', p.language, 'description', p.description, 'family', p.family,
        'flowering', p.flowering, 'curiosity', p.curiosity, 'sources', p.sources
      ) end as profile,
      coalesce((select jsonb_agg(jsonb_build_object(
        'startMonth', fp.start_month, 'endMonth', fp.end_month, 'region', fp.region,
        'sourceName', fp.source_name, 'sourceUrl', fp.source_url
      ) order by fp.start_month, fp.end_month)
        from species_flowering_periods fp where fp.species_id = s.id), '[]'::jsonb) as "floweringPeriods",
      case when e.id is not null then jsonb_build_object(
        'language', e.language, 'content', coalesce(e.extract, e.description),
        'source', e.source, 'url', e.source_url, 'license', e.license, 'licenseUrl', e.license_url
      ) end as enrichment,
      case when e.image_url is not null then jsonb_build_object(
        'url', e.image_url, 'sourceUrl', e.image_source_url, 'author', e.image_author,
        'license', e.image_license, 'licenseUrl', e.image_license_url, 'attribution', e.image_attribution
      ) end as image
    from species s
    left join lateral (
      select * from species_profiles where species_id = s.id
      order by array_position(${order}, language) nulls last, id limit 1
    ) p on true
    left join lateral (
      select * from species_enrichments where species_id = s.id and source = 'WIKIPEDIA'
      order by array_position(${order}, language) nulls last, id limit 1
    ) e on true
    where ${condition} order by s.id limit ${limit} offset ${offset}
  `)
}

// La lista pesa unos 500 KB y se pide al abrir cada pantalla; calcularla recorre las ubicaciones de
// cada especie. El catálogo botánico apenas cambia, así que se cachea 30 minutos con deduplicación.
const SPECIES_TTL_MS = 30 * 60_000
const listCache = createTtlCache<Awaited<ReturnType<typeof computeSpeciesList>>>(SPECIES_TTL_MS, 60)
const speciesCache = createTtlCache<Record<string, unknown> | null>(SPECIES_TTL_MS, 500)
const speciesDetailCache = createTtlCache<SpeciesDetail | null>(SPECIES_TTL_MS, 500)

/** Solo para los tests: olvida las listas y fichas guardadas. */
export function resetSpeciesListCache() {
  listCache.clear()
  speciesCache.clear()
  speciesDetailCache.clear()
}

export function listSpecies(limit: number, offset: number, language: string, month?: number, region?: string) {
  const key = JSON.stringify([limit, offset, language, month ?? null, region ?? null])
  return listCache.getOrLoad(key, () => computeSpeciesList(limit, offset, language, month, region))
}

async function computeSpeciesList(limit: number, offset: number, language: string, month?: number, region?: string) {
  const condition = month === undefined ? sql`true` : sql`exists (
    select 1 from species_flowering_periods fp where fp.species_id = s.id
    ${region === undefined ? sql`` : sql`and lower(fp.region) = lower(${region})`}
    and (case when fp.start_month <= fp.end_month
      then ${month} between fp.start_month and fp.end_month
      else ${month} >= fp.start_month or ${month} <= fp.end_month end)
  )`
  const [rows, count] = await Promise.all([
    selectSpecies(condition, limit, offset, language),
    db.execute<{ total: number }>(sql`select count(*)::int as total from species s where ${condition}`),
  ])
  return { total: count.rows[0]?.total ?? 0, returned: rows.rows.length, limit, offset,
    month: month ?? null, region: region ?? null, species: rows.rows }
}

export function getSpecies(id: number, language: string) {
  return speciesCache.getOrLoad(`${id}:${language}`, async () =>
    (await selectSpecies(sql`s.id = ${id}`, 1, 0, language)).rows[0] ?? null,
  )
}

export interface SpeciesDetail extends Record<string, unknown> {
  greenAreas: Array<{ groupSlug: string, id: number, name: string, plants: number, hasArticle: boolean }>
  locations: {
    total: number
    returned: number
    nextAfterId: number | null
    items: Array<{ id: number, latitude: number, longitude: number, district: string | null,
      neighborhood: string | null, source: string, sourceUrl: string }>
  }
}

// Ficha completa de una especie: fila del catálogo (con perfil editorial y
// enriquecimiento Wikipedia resueltos por idioma) más sus ubicaciones reales
// para el mapa. Ubicaciones paginadas por clave (`afterLocationId`) porque un
// taxón puede tener decenas de miles de ejemplares en el inventario.
export function getSpeciesDetail(id: number, language: string, locationLimit: number, afterLocationId: number) {
  return speciesDetailCache.getOrLoad(`${id}:${language}:${locationLimit}:${afterLocationId}`, async () => {
    const species = await getSpecies(id, language)
    if (!species) return null
    const [greenAreas, totals, page] = await Promise.all([
      greenAreasForSpecies(id),
      db.execute<{ total: number }>(sql`select count(*)::int as total from plant_locations where species_id = ${id}`),
      db.execute<{ id: number, latitude: number, longitude: number, district: string | null,
        neighborhood: string | null, source: string, sourceUrl: string }>(sql`
        select id, latitude, longitude, district, neighborhood, source, source_url as "sourceUrl"
        from plant_locations
        where species_id = ${id} and id > ${afterLocationId}
        order by id
        limit ${locationLimit}`),
    ])
    const items = page.rows
    return {
      ...species,
      // Parques y jardines donde se encuentra la especie (NM-08, PA 3013).
      greenAreas,
      locations: {
        total: totals.rows[0]?.total ?? 0,
        returned: items.length,
        nextAfterId: items.length === locationLimit ? items[items.length - 1]?.id ?? null : null,
        items,
      },
    }
  })
}
