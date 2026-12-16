import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { createTtlCache } from './ttlCache.js'

export type DataSource = {
  code: string; provider: string; name: string; url: string
  license: string; licenseUrl: string; attribution: string
  logoUrl: string | null; lastDownloadedAt: string | null
  /** Solo en /sources: plantas guardadas de esta fuente. */
  storedRecords?: number
}

const fields = sql`d.code, d.provider, d.name, d.url, d.license, d.license_url as "licenseUrl",
  d.attribution, d.logo_url as "logoUrl", d.last_downloaded_at as "lastDownloadedAt"`
const storedRecords = sql`, (select count(*)::int from plant_locations p where p.source = d.code) as "storedRecords"`

const SOURCE_TTL_MS = 60 * 60_000
const listCache = createTtlCache<DataSource[]>(SOURCE_TTL_MS, 2)
const singleCache = createTtlCache<DataSource | null>(SOURCE_TTL_MS, 64)

// Lista de fuentes con el número de plantas guardadas de cada una.
export function listDataSources() {
  return listCache.getOrLoad('all', async () =>
    (await db.execute<DataSource>(sql`select ${fields} ${storedRecords} from data_sources d order by d.code`)).rows,
  )
}

// Una fuente por su código. Sin contador: se usa en cada ficha y no debe recorrer plant_locations.
export function getDataSource(code: string, withCount = false) {
  return singleCache.getOrLoad(`${code}:${withCount ? '1' : '0'}`, async () => {
    const query = sql`select ${fields} ${withCount ? storedRecords : sql``} from data_sources d where d.code = ${code}`
    return (await db.execute<DataSource>(query)).rows[0] ?? null
  })
}
