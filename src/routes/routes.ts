import { Router } from 'express'
import { requireAuth } from '../middlewares/auth.js'
import { rateLimit } from '../middlewares/rateLimit.js'
import { routeAccessController, routeCreate, routeDetail, routeOffline, routeRemove, routesList, routeUpdate } from '../controllers/routesController.js'

export const routesRouter = Router()

// /:id dinámico al final: el listado no colisiona con el detalle.
routesRouter.get('/', routesList)
routesRouter.post('/', requireAuth, rateLimit({ max: 20, windowMs: 60_000 }), routeCreate)
routesRouter.get('/:id/directions', routeAccessController)
routesRouter.get('/:id/offline', routeOffline)
routesRouter.get('/:id', routeDetail)
routesRouter.put('/:id', requireAuth, routeUpdate)
routesRouter.delete('/:id', requireAuth, routeRemove)
