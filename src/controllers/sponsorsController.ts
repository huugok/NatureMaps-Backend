import type { Request, Response } from 'express'
import { sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { createTtlCache } from '../services/ttlCache.js'
import { handle, sendError } from './params.js'

const sponsorsCache = createTtlCache<unknown[]>(60 * 60_000, 1)

/** Comercios patrocinadores del mapa: entidades propias en BD, cargadas una vez
 *  por sesión y pintadas como los POIs pero en rosa/morado. */
export const sponsorsList = handle(async (_req: Request, res: Response) => {
  try {
    const rows = await sponsorsCache.getOrLoad('all', async () => {
      const result = await db.execute(sql`
        select id, name, business_name as "businessName", address as "sponsorLocation",
          latitude, longitude
        from sponsors
        order by business_name
      `)
      return result.rows
    })
    res.json(rows)
  } catch (error) { sendError(res, error) }
})
