import type { Request, Response } from 'express'
import { decimal, integer, language, sendError } from './params.js'
import { sessionFromRequest } from '../middlewares/auth.js'
import { sessionUser, type SessionUser } from '../services/auth.js'
import { createRoute, deleteRoute, getRoute, listRoutes, routeAccess, updateRoute } from '../services/routeCatalog.js'
import type { RouteUpdate } from '../services/routeCatalog.js'
import { getRouteOffline } from '../services/routeOffline.js'

// Catálogo de rutas botánico-culturales predefinidas y rutas propias de usuarios.

async function viewerFromRequest(req: Request): Promise<SessionUser | null> {
  const session = sessionFromRequest(req)
  return session ? sessionUser(session) : null
}

export async function routesList(req: Request, res: Response) {
  try {
    res.json(await listRoutes(await viewerFromRequest(req)))
  } catch (error) { sendError(res, error) }
}

export async function routeDetail(req: Request, res: Response) {
  try {
    const id = integer(req.params.id, 0, 1, 2_147_483_647, 'id')
    const route = await getRoute(id, await viewerFromRequest(req))
    if (!route) { res.status(404).json({ error: 'Ruta no encontrada' }); return }
    res.json(route)
  } catch (error) { sendError(res, error) }
}

export async function routeCreate(req: Request, res: Response) {
  try {
    const created = await createRoute(req.body as RouteUpdate, res.locals.user as SessionUser)
    res.status(201).location(`/routes/${created.id}`).json(created)
  } catch (error) { sendError(res, error) }
}

export async function routeUpdate(req: Request, res: Response) {
  try {
    const id = integer(req.params.id, 0, 1, 2_147_483_647, 'id')
    res.json(await updateRoute(id, req.body as RouteUpdate, res.locals.user as SessionUser))
  } catch (error) { sendError(res, error) }
}

/** Borrado permanente (la app lo pide tras el diálogo de confirmación). */
export async function routeRemove(req: Request, res: Response) {
  try {
    const id = integer(req.params.id, 0, 1, 2_147_483_647, 'id')
    await deleteRoute(id, res.locals.user as SessionUser)
    res.status(204).end()
  } catch (error) { sendError(res, error) }
}

/** Cómo llegar al inicio: distancia, tiempo y tramo desde la ubicación actual. */
export async function routeAccessController(req: Request, res: Response) {
  try {
    const id = integer(req.params.id, 0, 1, 2_147_483_647, 'id')
    const latitude = decimal(req.query.lat, 'lat', -90, 90)
    const longitude = decimal(req.query.lon, 'lon', -180, 180)
    const access = await routeAccess(id, { latitude, longitude }, await viewerFromRequest(req))
    if (!access) { res.status(404).json({ error: 'Ruta no encontrada' }); return }
    res.json(access)
  } catch (error) { sendError(res, error) }
}

export async function routeOffline(req: Request, res: Response) {
  try {
    const id = integer(req.params.id, 0, 1, 2_147_483_647, 'id')
    const requested = language(req.query.lang)
    const packet = await getRouteOffline(id, requested === 'va' ? 'ca' : requested, await viewerFromRequest(req))
    if (!packet) { res.status(404).json({ error: 'Ruta no encontrada' }); return }
    res.json(packet)
  } catch (error) { sendError(res, error) }
}
