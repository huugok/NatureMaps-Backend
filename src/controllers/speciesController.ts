import type { Request, Response } from 'express'
import { CatalogError } from '../services/catalogError.js'
import { getSpeciesDetail, listSpecies } from '../services/speciesCatalog.js'
import { lookupSpeciesSheet } from '../services/speciesLookup.js'
import { clearAllCatalogCaches } from '../services/ttlCache.js'
import { enrichCatalogSpecies } from '../services/wikipediaImport.js'

function number(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))
    || Number(value) < min || Number(value) > max) throw new CatalogError(400, 'Parámetro numérico inválido')
  return Number(value)
}

function errorResponse(res: Response, error: unknown) {
  res.status(error instanceof CatalogError ? error.status : 500)
    .json({ error: error instanceof CatalogError ? error.message : 'No se pudo procesar el catálogo de especies' })
}

export async function enrichSpeciesFromTrees(req: Request, res: Response) {
  try {
    const language = req.query.lang
    if (language !== undefined && language !== 'es' && language !== 'en') {
      throw new CatalogError(400, 'lang debe ser es o en')
    }
    const result = await enrichCatalogSpecies(number(req.query.limit, 20, 1, 200),
      number(req.query.afterId, 0, 0, 2_147_483_647), language)
    clearAllCatalogCaches()
    res.json(result)
  } catch (error) { errorResponse(res, error) }
}

/** POST /species/lookup {name}: ficha de una especie identificada, con el texto de Wikipedia si hace falta. No escribe en la base. */
export async function lookupSpecies(req: Request, res: Response) {
  try {
    const name: unknown = req.body?.name
    if (typeof name !== 'string' || name.trim() === '' || name.length > 120) {
      throw new CatalogError(400, 'name debe ser un nombre científico')
    }
    res.json(await lookupSpeciesSheet(name, requestedLanguage(req.query.lang)))
  } catch (error) { errorResponse(res, error) }
}

export async function speciesList(req: Request, res: Response) {
  try {
    const region = req.query.region
    if (region !== undefined && (typeof region !== 'string' || region.trim() === '' || region.length > 100)) {
      throw new CatalogError(400, 'region no es válido')
    }
    res.json(await listSpecies(number(req.query.limit, 200, 1, 200), number(req.query.offset, 0, 0, 10_000_000),
      requestedLanguage(req.query.lang), req.query.month === undefined ? undefined : number(req.query.month, 1, 1, 12),
      region === undefined ? undefined : region.trim()))
  } catch (error) { errorResponse(res, error) }
}

function requestedLanguage(value: unknown): string {
  if (value === undefined) return 'es'
  if (typeof value !== 'string' || value.length > 35) throw new CatalogError(400, 'lang no es válido')
  try { return Intl.getCanonicalLocales(value)[0] ?? 'es' } catch { throw new CatalogError(400, 'lang no es válido') }
}

export async function speciesDetail(req: Request, res: Response) {
  try {
    const id = number(req.params.id, 0, 1, 2_147_483_647)
    const detail = await getSpeciesDetail(id, requestedLanguage(req.query.lang),
      number(req.query.locationLimit, 50, 1, 200), number(req.query.afterLocationId, 0, 0, 2_147_483_647))
    if (!detail) { res.status(404).json({ error: 'Especie no encontrada' }); return }
    res.json(detail)
  } catch (error) { errorResponse(res, error) }
}
