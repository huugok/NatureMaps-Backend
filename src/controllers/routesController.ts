import type { Request, Response } from 'express'
import { decimal, integer, language, sendError } from './params.js'
import { canEditRoute, deleteRoute, getRoute, listRoutes, routeAccess, updateRoute } from '../services/routeCatalog.js'
import { getRouteOffline } from '../services/routeOffline.js'

// Catálogo de rutas botánico-culturales predefinidas. Sin parámetros: el
// catálogo se genera una vez y se lee tal cual (los GET abren en navegador).

export async function routesList(_req: Request, res: Response) {
  try {
    res.json(await listRoutes())
  } catch (error) { sendError(res, error) }
}

export async function routeDetail(req: Request, res: Response) {
  try {
    const id = integer(req.params.id, 0, 1, 2_147_483_647, 'id')
    const route = await getRoute(id)
    if (!route) { res.status(404).json({ error: 'Ruta no encontrada' }); return }
    res.json(route)
  } catch (error) { sendError(res, error) }
}

/** Modificación de una ruta: nombre, tema y paradas (la forma no se toca). */
export async function routeUpdate(req: Request, res: Response) {
  try {
    const id = integer(req.params.id, 0, 1, 2_147_483_647, 'id')
    const existing = await getRoute(id)
    if (!existing) { res.status(404).json({ error: 'Ruta no encontrada' }); return }
    if (!canEditRoute(existing.origin)) { res.status(403).json({ error: 'Solo se pueden editar rutas del usuario' }); return }
    const { name, theme, description, stops } = req.body ?? {}
    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'El nombre es obligatorio' }); return
    }
    if (typeof theme !== 'string' || !['botanica', 'cultural', 'mixta', 'sponsor'].includes(theme)) {
      res.status(400).json({ error: 'Tema no válido' }); return
    }
    if (typeof description !== 'string' || !description.trim()) {
      res.status(400).json({ error: 'La descripción es obligatoria' }); return
    }
    if (!Array.isArray(stops) || stops.length < 2) {
      res.status(400).json({ error: 'La ruta necesita al menos dos paradas' }); return
    }
    const KINDS = ['planta', 'poi', 'sponsor']
    for (const stop of stops) {
      if (typeof stop !== 'object' || stop === null ||
          !KINDS.includes(stop.kind) ||
          typeof stop.id !== 'number' || !Number.isFinite(stop.id) ||
          typeof stop.name !== 'string' || !stop.name.trim() ||
          typeof stop.latitude !== 'number' || !Number.isFinite(stop.latitude) || stop.latitude < -90 || stop.latitude > 90 ||
          typeof stop.longitude !== 'number' || !Number.isFinite(stop.longitude) || stop.longitude < -180 || stop.longitude > 180 ||
          (stop.speciesId !== null && (typeof stop.speciesId !== 'number' || !Number.isFinite(stop.speciesId)))) {
        res.status(400).json({ error: 'Parada no válida: kind, id, name, latitude/longitude y speciesId' }); return
      }
    }
    const updated = await updateRoute(id, { name: name.trim(), theme, description: description.trim(), stops })
    if (!updated) { res.status(404).json({ error: 'Ruta no encontrada' }); return }
    res.json(updated)
  } catch (error) { sendError(res, error) }
}

/** Borrado permanente (la app lo pide tras el diálogo de confirmación). */
export async function routeRemove(req: Request, res: Response) {
  try {
    const id = integer(req.params.id, 0, 1, 2_147_483_647, 'id')
    const existing = await getRoute(id)
    if (!existing) { res.status(404).json({ error: 'Ruta no encontrada' }); return }
    if (!canEditRoute(existing.origin)) { res.status(403).json({ error: 'Solo se pueden borrar rutas del usuario' }); return }
    const removed = await deleteRoute(id)
    if (!removed) { res.status(404).json({ error: 'Ruta no encontrada' }); return }
    res.status(204).end()
  } catch (error) { sendError(res, error) }
}

/** Cómo llegar al inicio: distancia, tiempo y tramo desde la ubicación actual. */
export async function routeAccessController(req: Request, res: Response) {
  try {
    const id = integer(req.params.id, 0, 1, 2_147_483_647, 'id')
    const latitude = decimal(req.query.lat, 'lat', -90, 90)
    const longitude = decimal(req.query.lon, 'lon', -180, 180)
    const access = await routeAccess(id, { latitude, longitude })
    if (!access) { res.status(404).json({ error: 'Ruta no encontrada' }); return }
    res.json(access)
  } catch (error) { sendError(res, error) }
}

export async function routeOffline(req: Request, res: Response) {
  try {
    const id = integer(req.params.id, 0, 1, 2_147_483_647, 'id')
    const requested = language(req.query.lang)
    const packet = await getRouteOffline(id, requested === 'va' ? 'ca' : requested)
    if (!packet) { res.status(404).json({ error: 'Ruta no encontrada' }); return }
    res.json(packet)

  } catch (error) { sendError(res, error) }
}
