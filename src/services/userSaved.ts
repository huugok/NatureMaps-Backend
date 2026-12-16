import { and, desc, eq } from 'drizzle-orm'
import { db } from '../db/index.js'
import { userFavorites, userHistory } from '../db/schema.js'
import { CatalogError } from './catalogError.js'

export const SAVED_KINDS = ['plant', 'place', 'route'] as const
export type SavedItemKind = (typeof SAVED_KINDS)[number]

export const HISTORY_INTERACTIONS = ['searched', 'identified', 'visited'] as const
export type HistoryInteraction = (typeof HISTORY_INTERACTIONS)[number]

export interface SavedItemBase {
  kind: SavedItemKind
  itemKey: string
  title: string
  subtitle: string | null
  imageUrl: string | null
  speciesId: number | null
  scientificName: string | null
  groupSlug: string | null
  routeId: number | null
  latitude: number | null
  longitude: number | null
}

export interface FavoriteView extends SavedItemBase {
  savedAt: string
}

export interface HistoryView extends SavedItemBase {
  interaction: HistoryInteraction
  context: string | null
  updatedAt: string
}

export interface SavedResponse {
  favorites: FavoriteView[]
  history: HistoryView[]
}

const HISTORY_LIMIT = 100

function parseKind(value: unknown): SavedItemKind {
  if (typeof value !== 'string' || !SAVED_KINDS.includes(value as SavedItemKind)) {
    throw new CatalogError(400, 'kind debe ser plant, place o route')
  }
  return value as SavedItemKind
}

function parseInteraction(value: unknown): HistoryInteraction {
  if (typeof value !== 'string' || !HISTORY_INTERACTIONS.includes(value as HistoryInteraction)) {
    throw new CatalogError(400, 'interaction debe ser searched, identified o visited')
  }
  return value as HistoryInteraction
}

function requiredText(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CatalogError(400, `Falta ${name}`)
  }
  const text = value.trim()
  if (text.length > max) throw new CatalogError(400, `${name} es demasiado largo`)
  return text
}

function optionalText(value: unknown, name: string, max: number): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new CatalogError(400, `${name} debe ser texto`)
  const text = value.trim()
  if (text.length === 0) return null
  if (text.length > max) throw new CatalogError(400, `${name} es demasiado largo`)
  return text
}

function optionalInt(value: unknown, name: string): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new CatalogError(400, `${name} debe ser un entero`)
  }
  return value
}

function optionalCoord(value: unknown, name: string, min: number, max: number): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new CatalogError(400, `${name} debe ser un número entre ${min} y ${max}`)
  }
  return value
}

function optionalDate(value: unknown, name: string): Date {
  if (value === undefined || value === null) return new Date()
  if (typeof value !== 'string') throw new CatalogError(400, `${name} debe ser una fecha ISO válida`)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new CatalogError(400, `${name} debe ser una fecha ISO válida`)
  return date
}

function parseBaseItem(body: Record<string, unknown>): SavedItemBase {
  return {
    kind: parseKind(body.kind),
    itemKey: requiredText(body.itemKey, 'itemKey', 255),
    title: requiredText(body.title, 'title', 300),
    subtitle: optionalText(body.subtitle, 'subtitle', 300),
    imageUrl: optionalText(body.imageUrl, 'imageUrl', 2048),
    speciesId: optionalInt(body.speciesId, 'speciesId'),
    scientificName: optionalText(body.scientificName, 'scientificName', 300),
    groupSlug: optionalText(body.groupSlug, 'groupSlug', 150),
    routeId: optionalInt(body.routeId, 'routeId'),
    latitude: optionalCoord(body.latitude, 'latitude', -90, 90),
    longitude: optionalCoord(body.longitude, 'longitude', -180, 180),
  }
}

function baseView(row: typeof userFavorites.$inferSelect | typeof userHistory.$inferSelect): SavedItemBase {
  return {
    kind: row.kind as SavedItemKind,
    itemKey: row.itemKey,
    title: row.title,
    subtitle: row.subtitle,
    imageUrl: row.imageUrl,
    speciesId: row.speciesId,
    scientificName: row.scientificName,
    groupSlug: row.groupSlug,
    routeId: row.routeId,
    latitude: row.latitude,
    longitude: row.longitude,
  }
}

function favoriteView(row: typeof userFavorites.$inferSelect): FavoriteView {
  return { ...baseView(row), savedAt: row.savedAt.toISOString() }
}

function historyView(row: typeof userHistory.$inferSelect): HistoryView {
  return {
    ...baseView(row),
    interaction: row.interaction as HistoryInteraction,
    context: row.context,
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function listSaved(userId: number): Promise<SavedResponse> {
  const [favoriteRows, historyRows] = await Promise.all([
    db.select().from(userFavorites).where(eq(userFavorites.userId, userId)).orderBy(desc(userFavorites.savedAt)),
    db.select().from(userHistory).where(eq(userHistory.userId, userId)).orderBy(desc(userHistory.updatedAt)).limit(HISTORY_LIMIT),
  ])
  return {
    favorites: favoriteRows.map(favoriteView),
    history: historyRows.map(historyView),
  }
}

export async function upsertFavorite(userId: number, body: Record<string, unknown>): Promise<FavoriteView> {
  const base = parseBaseItem(body)
  const savedAt = optionalDate(body.savedAt, 'savedAt')
  const [row] = await db
    .insert(userFavorites)
    .values({ userId, ...base, savedAt })
    .onConflictDoUpdate({
      target: [userFavorites.userId, userFavorites.kind, userFavorites.itemKey],
      set: {
        title: base.title,
        subtitle: base.subtitle,
        imageUrl: base.imageUrl,
        speciesId: base.speciesId,
        scientificName: base.scientificName,
        groupSlug: base.groupSlug,
        routeId: base.routeId,
        latitude: base.latitude,
        longitude: base.longitude,
        savedAt,
      },
    })
    .returning()
  if (!row) throw new Error('No se pudo guardar el favorito')
  return favoriteView(row)
}

export async function removeFavorite(userId: number, rawKind: unknown, rawItemKey: unknown): Promise<void> {
  const kind = parseKind(rawKind)
  const itemKey = requiredText(rawItemKey, 'itemKey', 255)
  await db
    .delete(userFavorites)
    .where(and(eq(userFavorites.userId, userId), eq(userFavorites.kind, kind), eq(userFavorites.itemKey, itemKey)))
}

export async function upsertHistory(userId: number, body: Record<string, unknown>): Promise<HistoryView> {
  const base = parseBaseItem(body)
  const interaction = parseInteraction(body.interaction)
  const context = optionalText(body.context, 'context', 300)
  const updatedAt = optionalDate(body.updatedAt, 'updatedAt')
  const [row] = await db
    .insert(userHistory)
    .values({ userId, ...base, interaction, context, updatedAt })
    .onConflictDoUpdate({
      target: [userHistory.userId, userHistory.kind, userHistory.itemKey],
      set: {
        title: base.title,
        subtitle: base.subtitle,
        imageUrl: base.imageUrl,
        speciesId: base.speciesId,
        scientificName: base.scientificName,
        groupSlug: base.groupSlug,
        routeId: base.routeId,
        latitude: base.latitude,
        longitude: base.longitude,
        interaction,
        context,
        updatedAt,
      },
    })
    .returning()
  if (!row) throw new Error('No se pudo guardar el historial')
  return historyView(row)
}

export async function removeHistoryItem(userId: number, rawKind: unknown, rawItemKey: unknown): Promise<void> {
  const kind = parseKind(rawKind)
  const itemKey = requiredText(rawItemKey, 'itemKey', 255)
  await db
    .delete(userHistory)
    .where(and(eq(userHistory.userId, userId), eq(userHistory.kind, kind), eq(userHistory.itemKey, itemKey)))
}

export async function clearHistory(userId: number): Promise<void> {
  await db.delete(userHistory).where(eq(userHistory.userId, userId))
}
