import { Router } from 'express'
import { deleteFavorite, deleteHistory, deleteHistoryItem, getSaved, postHistory, putFavorite } from '../controllers/meController.js'
import { requireAuth } from '../middlewares/auth.js'

export const meRouter = Router()

meRouter.use(requireAuth)
meRouter.get('/saved', getSaved)
meRouter.put('/favorites', putFavorite)
meRouter.delete('/favorites/:kind/:itemKey', deleteFavorite)
meRouter.post('/history', postHistory)
meRouter.delete('/history/:kind/:itemKey', deleteHistoryItem)
meRouter.delete('/history', deleteHistory)
