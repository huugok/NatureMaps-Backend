import { Router } from 'express'
import { getCatalog, getNearby, getState, patchProfile, postCapture, postClaim, postEvent, putProfile, putReward } from '../controllers/adventureController.js'
import { requireAuth } from '../middlewares/auth.js'
import { rateLimit } from '../middlewares/rateLimit.js'

export const adventureRouter = Router()

adventureRouter.use(requireAuth)
adventureRouter.get('/estado', getState)
adventureRouter.put('/perfil', putProfile)
adventureRouter.patch('/perfil', patchProfile)
adventureRouter.put('/premios/:type', putReward)
adventureRouter.post('/eventos', rateLimit({ max: 120, windowMs: 60_000 }), postEvent)
adventureRouter.post('/misiones/:code/recoger', postClaim)

// NM-29 · Caza de especies.
adventureRouter.get('/catalogo', getCatalog)
adventureRouter.get('/cerca', rateLimit({ max: 60, windowMs: 60_000 }), getNearby)
adventureRouter.post('/capturas', rateLimit({ max: 30, windowMs: 60_000 }), postCapture)
