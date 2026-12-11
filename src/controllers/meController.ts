import type { Request, Response } from 'express'
import type { SessionUser } from '../services/auth.js'
import * as userSaved from '../services/userSaved.js'
import { handle, sendError } from './params.js'

function body(req: Request): Record<string, unknown> {
  return typeof req.body === 'object' && req.body !== null ? req.body as Record<string, unknown> : {}
}

function accountId(res: Response): number | null {
  const user = res.locals.user as SessionUser
  if (user.kind !== 'user') {
    res.status(403).json({ error: 'Los alumnos no tienen favoritos ni historial personal' })
    return null
  }
  return user.id
}

function withUser(run: (userId: number, req: Request, res: Response) => Promise<void>) {
  return handle(async (req: Request, res: Response) => {
    try {
      const userId = accountId(res)
      if (userId === null) return
      await run(userId, req, res)
    } catch (error) { sendError(res, error) }
  })
}

/** GET /me/saved — favoritos e historial del usuario autenticado. */
export const getSaved = withUser(async (userId, _req, res) => {
  res.json(await userSaved.listSaved(userId))
})

/** PUT /me/favorites — guarda o actualiza un favorito. */
export const putFavorite = withUser(async (userId, req, res) => {
  res.status(200).json(await userSaved.upsertFavorite(userId, body(req)))
})

/** DELETE /me/favorites/:kind/:itemKey — elimina un favorito concreto. */
export const deleteFavorite = withUser(async (userId, req, res) => {
  await userSaved.removeFavorite(userId, req.params.kind, req.params.itemKey)
  res.status(204).end()
})

/** POST /me/history — guarda o actualiza un registro del historial. */
export const postHistory = withUser(async (userId, req, res) => {
  res.status(200).json(await userSaved.upsertHistory(userId, body(req)))
})

/** DELETE /me/history/:kind/:itemKey — elimina un registro concreto del historial. */
export const deleteHistoryItem = withUser(async (userId, req, res) => {
  await userSaved.removeHistoryItem(userId, req.params.kind, req.params.itemKey)
  res.status(204).end()
})

/** DELETE /me/history — vacía todo el historial del usuario. */
export const deleteHistory = withUser(async (userId, _req, res) => {
  await userSaved.clearHistory(userId)
  res.status(204).end()
})
