import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { neonConfig } from '@neondatabase/serverless'
import { PGlite } from '@electric-sql/pglite'

// Arnés compartido por las suites: PostgreSQL en WASM detrás del protocolo HTTP
// de Neon, con todas las migraciones del journal ya aplicadas. Ninguna suite
// debe volver a copiar `wireResult` ni la carga de migraciones.

/** Traduce el resultado de PGlite al formato HTTP de Neon (rowAsArray). */
export function wireResult(result, query) {
  const fields = result.fields.map((field) => ({ ...field, format: 'text' }))
  return {
    fields,
    rows: result.rows.map((row) => fields.map(({ name, dataTypeID }) => {
      const value = row[name]
      if (value === null || value === undefined) return null
      if (dataTypeID === 114 || dataTypeID === 3802) return JSON.stringify(value)
      if (typeof value === 'boolean') return value ? 't' : 'f'
      // Las columnas date llegan como AAAA-MM-DD, igual que desde Neon.
      if (dataTypeID === 1082 && value instanceof Date) return value.toISOString().slice(0, 10)
      // timestamp sin zona: Neon lo manda sin «Z» y Drizzle le añade la zona al leerlo.
      if (dataTypeID === 1114 && value instanceof Date) return value.toISOString().replace('T', ' ').replace('Z', '')
      if (value instanceof Date) return value.toISOString()
      return String(value)
    })),
    rowCount: result.affectedRows ?? result.rows.length,
    command: query.trim().split(/\s+/)[0].toUpperCase(),
    rowAsArray: true,
  }
}

// Raíz del repositorio por defecto: este fichero vive en tests/support/.
const DEFAULT_ROOT = new URL('../../', import.meta.url)

function toDirectoryUrl(rootDir) {
  if (rootDir instanceof URL) return rootDir
  const path = rootDir.endsWith('/') ? rootDir : `${rootDir}/`
  return pathToFileURL(path)
}

/**
 * Arranca PGlite con todas las migraciones aplicadas y desvía el driver HTTP de
 * Neon a PGlite. Devuelve { pg, restore } — llama a restore() en el finally.
 *
 * `rootDir` es la raíz del repo (donde está `drizzle/`); por defecto se deduce
 * de la ubicación de este módulo. Cerrar `pg` sigue siendo cosa de la suite.
 *
 * `options.snapshot` acepta un Blob/File con un dataDir de PGlite comprimido
 * (el generado por scripts/snapshot-db.mjs). Con él no se aplican migraciones:
 * el snapshot ya trae el esquema y los datos reales. Es lo que usa el arranque
 * local sin red; los tests siguen llamando a la función sin opciones.
 */
async function clearCatalogCaches() {
  try {
    const mod = await import('../../src/services/ttlCache.ts')
    mod.clearAllCatalogCaches?.()
  } catch {
    // En scripts ejecutados sin tsx no hay cachés TS cargadas.
  }
}

export async function startFixtureDatabase(rootDir = DEFAULT_ROOT, options = {}) {
  await clearCatalogCaches()
  const { snapshot } = options
  const base = toDirectoryUrl(rootDir)
  const pg = snapshot ? new PGlite({ loadDataDir: snapshot }) : new PGlite()
  await pg.waitReady
  if (snapshot) {
    // El snapshot versionado no trae las migraciones posteriores a su captura:
    // usuarios, clases y condiciones del login (0012/0013), dueño de rutas y administración (0014)
    // y modo aventura (0015) solo se aplican si faltan, por si el snapshot se regenera ya con ellas.
    // (0010/0011 deben comprobarse antes de 0014 porque 0011 asigna user_id=1.)
    const pending = [
      ['0010_route_ownership', "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'routes' and column_name = 'origen') as applied"],
      ['0011_route_user_origin', "select exists (select 1 from pg_constraint where conname = 'routes_origin_check' and pg_get_constraintdef(oid) like '%Usuario%') as applied"],
      ['0012_usuarios_clases', "select to_regclass('public.classes') is not null as applied"],
      ['0013_condiciones', "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'users' and column_name = 'terms_accepted_at') as applied"],
      ['0014_route_owner_admin', "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'users' and column_name = 'is_admin') as applied"],
      ['0015_modo_aventura', "select to_regclass('public.adventure_events') is not null as applied"],
      ['0016_low_justice', "select to_regclass('public.user_favorites') is not null as applied"],
      ['0017_modo_educativo', "select to_regclass('public.test_attempts') is not null as applied"],
      ['0018_test_final', "select to_regclass('public.edu_questions') is not null as applied"],
    ]
    for (const [tag, check] of pending) {
      const { rows } = await pg.query(check)
      if (!rows[0].applied) await pg.exec(await readFile(new URL(`drizzle/${tag}.sql`, base), 'utf8'))
    }
  } else {
    const journal = JSON.parse(await readFile(new URL('drizzle/meta/_journal.json', base), 'utf8'))
    for (const entry of journal.entries) {
      await pg.exec(await readFile(new URL(`drizzle/${entry.tag}.sql`, base), 'utf8'))
    }
  }

  const originalNeonFetch = neonConfig.fetchFunction
  const originalDatabaseUrl = process.env.DATABASE_URL

  async function execute(client, query) {
    return wireResult(await client.query(query.query, query.params), query.query)
  }

  const rawExec = pg.exec.bind(pg)
  const rawQuery = pg.query.bind(pg)
  const isMutationSql = (sqlText) => /^\s*(insert|update|delete|truncate|alter|drop)\b/i.test(sqlText)
  pg.exec = async (sqlText, ...rest) => {
    const out = await rawExec(sqlText, ...rest)
    if (typeof sqlText === 'string' && isMutationSql(sqlText)) await clearCatalogCaches()
    return out
  }
  pg.query = async (sqlText, ...rest) => {
    const out = await rawQuery(sqlText, ...rest)
    if (typeof sqlText === 'string' && isMutationSql(sqlText)) await clearCatalogCaches()
    return out
  }

  process.env.DATABASE_URL = 'postgresql://test:test@ep-test.eu-central-1.aws.neon.tech/test'
  neonConfig.fetchFunction = async (_url, init) => {
    const body = JSON.parse(init.body)
    try {
      if (body.queries) {
        const results = await pg.transaction(async (tx) => {
          const rows = []
          for (const query of body.queries) rows.push(await execute(tx, query))
          return rows
        })
        return Response.json({ results })
      }
      return Response.json(wireResult(await rawQuery(body.query, body.params), body.query))
    } catch (error) {
      return Response.json({ message: 'Fixture database error', code: error.code }, { status: 400 })
    }
  }

  return {
    pg,
    restore() {
      void clearCatalogCaches()
      neonConfig.fetchFunction = originalNeonFetch
      if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = originalDatabaseUrl
    },
  }
}
