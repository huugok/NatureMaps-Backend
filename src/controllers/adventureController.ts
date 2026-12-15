import { buyHint } from '../services/adventureHints.js'
import type { Request, Response } from 'express'
import * as adventure from '../services/adventure.js'
import * as captures from '../services/adventureCaptures.js'
import { awardRoutePacks, awardRouteSeeds, discoveryRoutes } from '../services/adventureRoutes.js'
import type { CaptureResult } from '../services/adventureCaptures.js'
import { runTestAction } from '../services/adventureTestTools.js'
import type { SessionUser } from '../services/auth.js'
import { handle, sendError } from './params.js'

// Modo aventura (/aventura). Solo cuentas con contraseña: los alumnos usan el modo
// educativo de su clase y no tienen perfil de jugador.

function body(req: Request): Record<string, unknown> {
  return typeof req.body === 'object' && req.body !== null ? req.body as Record<string, unknown> : {}
}

function playerId(res: Response): number | null {
  const user = res.locals.user as SessionUser
  if (user.kind !== 'user') {
    res.status(403).json({ error: 'El modo aventura es para cuentas de usuario' })
    return null
  }
  return user.id
}

function action(run: (userId: number, req: Request) => Promise<unknown>) {
  return handle(async (req: Request, res: Response) => {
    try {
      const userId = playerId(res)
      if (userId === null) return
      res.json(await run(userId, req))
    } catch (error) { sendError(res, error) }
  })
}

/** GET /aventura/estado — perfil, nivel, logros, misiones y premios. */
export const getState = action((userId) => adventure.adventureState(userId))

/** PUT /aventura/perfil — país, fecha de nacimiento y forma de los títulos (con confirmación). */
export const putProfile = action((userId, req) => adventure.saveProfile(userId, body(req)))

/** PATCH /aventura/perfil — forma de los títulos o guía vista. */
export const patchProfile = action((userId, req) => adventure.updateProfile(userId, body(req)))

/** PUT /aventura/premios/:type — aplica o quita un premio. */
export const putReward = action((userId, req) => adventure.applyReward(userId, req.params.type, body(req)))

/** POST /aventura/eventos — registra algo que el jugador ha hecho. */
export const postEvent = action((userId, req) => adventure.addEvent(userId, body(req)))

/** POST /aventura/misiones/:code/recoger — cobra una misión completada. */
export const postClaim = action((userId, req) => adventure.claimMission(userId, req.params.code))

/** GET /aventura/catalogo — catálogo del juego (NM-29) con lo cazado y la energía del día. */
export const getCatalog = action((userId) => captures.playerCatalog(userId))

/** POST /aventura/capturas — apunta una especie identificada con la cámara. */
export const postCapture = action(async (userId, req) => withRoutePacks(userId, await captures.capture(userId, body(req))))

/** Si la captura completa una ruta de descubrimiento, la ruta da un sobre (una vez) y se avisa. */
async function withRoutePacks(userId: number, result: CaptureResult): Promise<CaptureResult & { completedRoutes: string[]; seedsGifted: number }> {
  if (result.status !== 'registrada') return { ...result, completedRoutes: [], seedsGifted: 0 }
  // Cada planta de una ruta que se encuentra por primera vez regala una bolsita de 3 semillas.
  const seedsGifted = await awardRouteSeeds(userId, result.speciesId)
  const { routes, state } = await awardRoutePacks(userId)
  return { ...result, state, completedRoutes: routes, seedsGifted }
}

/** GET /aventura/rutas — las 5 rutas de descubrimiento con su progreso. */
export const getDiscoveryRoutes = action((userId) => discoveryRoutes(userId).then((routes) => ({ routes })))

/** POST /aventura/caza — captura de la caza con semillas (zona brillante + foto verificada). */
export const postSeedHunt = action(async (userId, req) => withRoutePacks(userId, await captures.seedCapture(userId, body(req))))

/** POST /aventura/sobres/abrir — abre un sobre de semillas. */
export const postOpenPack = action((userId) => adventure.openPack(userId))

/** GET /aventura/cerca?lat=&lon= — especie del catálogo sin cazar más cercana. */
export const getNearby = action((userId, req) => captures.nearbyTarget(userId, req.query as Record<string, unknown>))

/** POST /aventura/pistas — gasta semillas en una pista (dirección, zona o ubicación exacta) de una planta sin cazar. */
export const postHint = action((userId, req) => buyHint(userId, body(req)))

/** POST /aventura/pruebas — simula rutas o desbloquea logros (solo en el backend local). */
export const postTest = action((userId, req) => runTestAction(userId, body(req).action))
