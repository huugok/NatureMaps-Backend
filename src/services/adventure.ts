import { and, eq, sql } from 'drizzle-orm'
import { db } from '../db/index.js'
import { adventureEvents, adventureMissionClaims, adventureProfiles, editorialArticles, greenAreas } from '../db/schema.js'
import { CatalogError } from './catalogError.js'
import {
  ACHIEVEMENTS, BONUS_CHANCE, BONUS_SEEDS, CAPTURES_ENABLED, EVENT_KINDS, EVENT_XP, MISSIONS, PACK_MISSIONS, REWARDS, SEEDS_PER_PACK,
  isoWeek, levelFromXp, localDay, localHour, longestStreak, periodKey, seedsFromEvents,
  type EventKind, type PeriodStats, type RewardType, type SeedsView, type Stats, testToolsEnabled,
} from './adventureRules.js'

// Modo aventura: perfil del jugador, eventos que dan XP, logros, misiones y premios.
// El estado completo (GET /aventura/estado) se recalcula en cada petición a partir de
// los eventos: son pocas filas por jugador y así no hay contadores que desincronizar.

export const TITLE_FORMS = ['ella', 'el', 'neutro'] as const
export type TitleForm = (typeof TITLE_FORMS)[number]

export interface AdventureProfileView {
  country: string
  birthDate: string
  titleForm: TitleForm
  applied: Record<RewardType, string | null>
  guideSeen: boolean
}

export interface AchievementView {
  id: string
  category: string
  progress: number
  goal: number
  unlocked: boolean
  reward: string
  pending: boolean
}

export interface MissionView {
  id: string
  period: string
  progress: number
  goal: number
  xp: number
  icon: string
  completed: boolean
  claimed: boolean
  pending: boolean
}

export interface RewardView {
  id: string
  type: RewardType
  unlocked: boolean
  achievement: string | null
  level: number | null
}

export interface AdventureState {
  profile: AdventureProfileView | null
  xp: number
  level: number
  xpInLevel: number
  xpForNext: number
  achievements: AchievementView[]
  missions: MissionView[]
  rewards: RewardView[]
  capturesEnabled: boolean
  /** Sobres y semillas de la caza con zona brillante. */
  seeds: SeedsView
  /** Hay herramientas de prueba (solo en el backend local). */
  testTools: boolean
}

type ProfileRow = typeof adventureProfiles.$inferSelect
type EventRow = typeof adventureEvents.$inferSelect

function profileView(row: ProfileRow): AdventureProfileView {
  return {
    country: row.country,
    birthDate: row.birthDate,
    titleForm: row.titleForm as TitleForm,
    applied: { title: row.appliedTitle, frame: row.appliedFrame, background: row.appliedBackground, melody: row.appliedMelody },
    guideSeen: row.guideSeen,
  }
}

async function loadProfile(userId: number): Promise<ProfileRow | null> {
  const [row] = await db.select().from(adventureProfiles).where(eq(adventureProfiles.userId, userId)).limit(1)
  return row ?? null
}

export async function requireProfile(userId: number): Promise<ProfileRow> {
  const row = await loadProfile(userId)
  if (!row) throw new CatalogError(409, 'Primero completa tus datos de jugador')
  return row
}

function stats(events: EventRow[], totalXp: number): Stats {
  const routes = events.filter((e) => e.kind === 'route_completed')
  const captures = CAPTURES_ENABLED ? events.filter((e) => e.kind === 'capture') : []
  const base: Stats = {
    greenAreas: new Set(events.filter((e) => e.kind === 'green_area_visited').map((e) => e.ref)).size,
    articles: new Set(events.filter((e) => e.kind === 'article_read').map((e) => e.ref)).size,
    routes: routes.length,
    walkedMeters: routes.reduce((sum, e) => sum + e.amount, 0),
    fastRoute: routes.some((e) => e.amount >= 2000 && e.minutes !== null && e.minutes <= 20),
    earlyRoute: routes.some((e) => localHour(e.createdAt) < 8),
    bestStreak: longestStreak(events.filter((e) => e.kind === 'mode_opened').map((e) => e.day)),
    species: new Set(captures.map((e) => e.ref)).size,
    level: levelFromXp(totalXp).level,
    achievements: 0,
  }
  base.achievements = ACHIEVEMENTS.filter((a) => isActive(a.needsCaptures) && a.progress(base) >= a.goal).length
  return base
}

function isActive(needsCaptures: boolean | undefined): boolean {
  return !needsCaptures || CAPTURES_ENABLED
}

function periodStats(events: EventRow[], allEvents: EventRow[]): PeriodStats {
  const captures = events.filter((e) => e.kind === 'capture')
  // Especie nueva: capturada en el periodo y nunca antes.
  const firstCapture = new Map<string, number>()
  for (const e of allEvents) if (e.kind === 'capture' && e.ref && !firstCapture.has(e.ref)) firstCapture.set(e.ref, e.id)
  return {
    modeOpened: events.filter((e) => e.kind === 'mode_opened').length,
    routes: events.filter((e) => e.kind === 'route_completed').length,
    greenAreas: new Set(events.filter((e) => e.kind === 'green_area_visited').map((e) => e.ref)).size,
    articles: events.filter((e) => e.kind === 'article_read').length,
    // Las misiones de caza cuentan cualquier planta fotografiada, entre o no en la colección.
    captures: CAPTURES_ENABLED ? captures.length + events.filter((e) => e.kind === 'photo').length : 0,
    newSpecies: CAPTURES_ENABLED ? captures.filter((e) => e.ref && firstCapture.get(e.ref) === e.id).length : 0,
  }
}

export async function adventureState(userId: number, now = new Date()): Promise<AdventureState> {
  const profile = await loadProfile(userId)
  const events = await db.select().from(adventureEvents).where(eq(adventureEvents.userId, userId)).orderBy(adventureEvents.id)
  const claims = await db.select().from(adventureMissionClaims).where(eq(adventureMissionClaims.userId, userId))
  const totalXp = events.reduce((sum, e) => sum + e.xp, 0) + claims.reduce((sum, c) => sum + c.xp, 0)
  const level = levelFromXp(totalXp)
  const all = stats(events, totalXp)

  const achievements: AchievementView[] = ACHIEVEMENTS.map((a) => {
    const pending = !isActive(a.needsCaptures)
    const progress = pending ? 0 : Math.min(a.progress(all), a.goal)
    return { id: a.id, category: a.category, progress, goal: a.goal, unlocked: !pending && progress >= a.goal, reward: a.reward, pending }
  })
  const unlocked = new Set(achievements.filter((a) => a.unlocked).map((a) => a.id))

  const today = localDay(now)
  const week = isoWeek(today)
  const byPeriod = {
    diaria: periodStats(events.filter((e) => e.day === today), events),
    semanal: periodStats(events.filter((e) => isoWeek(e.day) === week), events),
    aventurero: periodStats(events, events),
  }
  const missions: MissionView[] = MISSIONS.map((m) => {
    const pending = !isActive(m.needsCaptures)
    const progress = pending ? 0 : Math.min(m.progress(byPeriod[m.period], all), m.goal)
    const key = periodKey(m.period, today)
    const claimed = claims.some((c) => c.mission === m.id && c.period === key)
    return { id: m.id, period: m.period, progress, goal: m.goal, xp: m.xp, icon: m.icon, completed: !pending && progress >= m.goal, claimed, pending }
  })

  const rewards: RewardView[] = REWARDS.map((r) => ({
    id: r.id,
    type: r.type,
    unlocked: r.achievement ? unlocked.has(r.achievement) : level.level >= (r.level ?? Infinity),
    achievement: r.achievement ?? null,
    level: r.level ?? null,
  }))

  return {
    profile: profile ? profileView(profile) : null,
    xp: totalXp,
    level: level.level,
    xpInLevel: level.xpInLevel,
    xpForNext: level.xpForNext,
    achievements,
    missions,
    rewards,
    capturesEnabled: CAPTURES_ENABLED,
    seeds: seedsFromEvents(events),
    testTools: testToolsEnabled(),
  }
}

// --- Perfil -------------------------------------------------------------------------

function titleForm(value: unknown): TitleForm {
  if (typeof value !== 'string' || !TITLE_FORMS.includes(value as TitleForm)) throw new CatalogError(400, 'La forma de los títulos debe ser ella, el o neutro')
  return value as TitleForm
}

function country(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z]{2}$/.test(value.trim())) throw new CatalogError(400, 'El país debe ser un código de dos letras')
  return value.trim().toUpperCase()
}

function birthDate(value: unknown, now: Date): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new CatalogError(400, 'La fecha de nacimiento no es válida')
  const date = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new CatalogError(400, 'La fecha de nacimiento no es válida')
  if (value < '1900-01-01' || value > localDay(now)) throw new CatalogError(400, 'La fecha de nacimiento no es válida')
  return value
}

/** PUT /aventura/perfil — datos que se piden al entrar por primera vez, con confirmación. */
export async function saveProfile(userId: number, body: Record<string, unknown>, now = new Date()): Promise<AdventureState> {
  if (body.confirm !== true) throw new CatalogError(400, 'Confirma que los datos son correctos')
  const values = {
    country: country(body.country),
    birthDate: birthDate(body.birthDate, now),
    titleForm: body.titleForm === undefined ? 'neutro' as const : titleForm(body.titleForm),
  }
  await db.insert(adventureProfiles)
    .values({ userId, ...values, dataConfirmedAt: now })
    .onConflictDoUpdate({ target: adventureProfiles.userId, set: { ...values, dataConfirmedAt: now } })
  return adventureState(userId, now)
}

/** PATCH /aventura/perfil — forma de los títulos o guía vista. */
export async function updateProfile(userId: number, body: Record<string, unknown>): Promise<AdventureState> {
  await requireProfile(userId)
  const changes: Partial<ProfileRow> = {}
  if (body.titleForm !== undefined) changes.titleForm = titleForm(body.titleForm)
  if (body.guideSeen !== undefined) {
    if (typeof body.guideSeen !== 'boolean') throw new CatalogError(400, 'guideSeen debe ser true o false')
    changes.guideSeen = body.guideSeen
  }
  if (Object.keys(changes).length === 0) throw new CatalogError(400, 'No hay nada que cambiar')
  await db.update(adventureProfiles).set(changes).where(eq(adventureProfiles.userId, userId))
  return adventureState(userId)
}

// --- Premios ------------------------------------------------------------------------

const APPLIED_COLUMN = {
  title: 'appliedTitle',
  frame: 'appliedFrame',
  background: 'appliedBackground',
  melody: 'appliedMelody',
} as const

/** PUT /aventura/premios/:type — aplica un premio conseguido (uno por tipo) o lo quita con null. */
export async function applyReward(userId: number, type: unknown, body: Record<string, unknown>): Promise<AdventureState> {
  if (typeof type !== 'string' || !(type in APPLIED_COLUMN)) throw new CatalogError(404, 'Tipo de premio desconocido')
  const rewardType = type as RewardType
  await requireProfile(userId)
  const reward = body.reward
  if (reward !== null) {
    if (typeof reward !== 'string') throw new CatalogError(400, 'reward debe ser el id de un premio o null')
    const state = await adventureState(userId)
    const found = state.rewards.find((r) => r.id === reward)
    if (!found || found.type !== rewardType) throw new CatalogError(400, 'Ese premio no es de este tipo')
    if (!found.unlocked) throw new CatalogError(403, 'Todavía no has conseguido ese premio')
  }
  await db.update(adventureProfiles).set({ [APPLIED_COLUMN[rewardType]]: reward }).where(eq(adventureProfiles.userId, userId))
  return adventureState(userId)
}

// --- Eventos ------------------------------------------------------------------------

const MAX_ROUTES_PER_DAY = 10

export interface EventResult {
  recorded: boolean
  xp: number
  newAchievements: string[]
  state: AdventureState
}

async function existsArticle(slug: string): Promise<boolean> {
  const [row] = await db.select({ id: editorialArticles.id }).from(editorialArticles).where(eq(editorialArticles.slug, slug)).limit(1)
  return Boolean(row)
}

async function existsGreenArea(group: string): Promise<boolean> {
  const [row] = await db.select({ id: greenAreas.id }).from(greenAreas).where(eq(greenAreas.groupSlug, group)).limit(1)
  return Boolean(row)
}

function slugRef(value: unknown, name: string): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(value)) throw new CatalogError(400, `${name} no es válido`)
  return value
}

function boundedInteger(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new CatalogError(400, `${name} debe ser un entero entre ${min} y ${max}`)
  return value
}

async function hasEvent(userId: number, kind: string, ref: string | null, day?: string): Promise<boolean> {
  const conditions = [eq(adventureEvents.userId, userId), eq(adventureEvents.kind, kind)]
  if (ref !== null) conditions.push(eq(adventureEvents.ref, ref))
  if (day) conditions.push(eq(adventureEvents.day, day))
  const [row] = await db.select({ id: adventureEvents.id }).from(adventureEvents).where(and(...conditions)).limit(1)
  return Boolean(row)
}

/** Inserta un evento ya validado y devuelve el estado con los logros que acaba de desbloquear. */
export async function recordEvent(
  userId: number,
  event: { kind: EventKind; ref: string | null; amount?: number; minutes?: number | null; xp: number },
  now: Date,
): Promise<EventResult> {
  const before = await adventureState(userId, now)
  await db.insert(adventureEvents).values({
    userId, kind: event.kind, ref: event.ref, amount: event.amount ?? 0, minutes: event.minutes ?? null, xp: event.xp, day: localDay(now), createdAt: now,
  })
  const state = await adventureState(userId, now)
  const had = new Set(before.achievements.filter((a) => a.unlocked).map((a) => a.id))
  return { recorded: true, xp: event.xp, newAchievements: state.achievements.filter((a) => a.unlocked && !had.has(a.id)).map((a) => a.id), state }
}

async function notRecorded(userId: number, now: Date): Promise<EventResult> {
  return { recorded: false, xp: 0, newAchievements: [], state: await adventureState(userId, now) }
}

/** POST /aventura/eventos — algo que el jugador ha hecho en la app. Los repetidos no cuentan. */
export async function addEvent(userId: number, body: Record<string, unknown>, now = new Date()): Promise<EventResult> {
  await requireProfile(userId)
  const kind = body.kind
  if (typeof kind !== 'string' || !EVENT_KINDS.includes(kind as (typeof EVENT_KINDS)[number])) throw new CatalogError(400, 'Tipo de evento no válido')
  const day = localDay(now)

  if (kind === 'mode_opened') {
    if (await hasEvent(userId, kind, null, day)) return notRecorded(userId, now)
    return recordEvent(userId, { kind, ref: null, xp: EVENT_XP[kind] }, now)
  }
  if (kind === 'article_read') {
    const ref = slugRef(body.ref, 'El artículo')
    if (!(await existsArticle(ref))) throw new CatalogError(404, 'No existe ese artículo')
    if (await hasEvent(userId, kind, ref)) return notRecorded(userId, now)
    return recordEvent(userId, { kind, ref, xp: EVENT_XP[kind] }, now)
  }
  if (kind === 'green_area_visited') {
    const ref = slugRef(body.ref, 'La zona verde')
    if (!(await existsGreenArea(ref))) throw new CatalogError(404, 'No existe esa zona verde')
    if (await hasEvent(userId, kind, ref, day)) return notRecorded(userId, now)
    return recordEvent(userId, { kind, ref, xp: EVENT_XP[kind] }, now)
  }
  // route_completed
  const meters = boundedInteger(body.meters, 'meters', 1, 100_000)
  const minutes = boundedInteger(body.minutes, 'minutes', 1, 1440)
  const ref = body.ref === undefined ? null : slugRef(body.ref, 'La ruta')
  const [counted] = await db.select({ total: sql<number>`count(*)::int` }).from(adventureEvents)
    .where(and(eq(adventureEvents.userId, userId), eq(adventureEvents.kind, kind), eq(adventureEvents.day, day)))
  if ((counted?.total ?? 0) >= MAX_ROUTES_PER_DAY) return notRecorded(userId, now)
  return recordEvent(userId, { kind: 'route_completed', ref, amount: meters, minutes, xp: EVENT_XP.route_completed }, now)
}

// --- Misiones -----------------------------------------------------------------------

/** POST /aventura/misiones/:code/recoger — cobra la XP de una misión completada. */
export async function claimMission(userId: number, code: unknown, now = new Date()): Promise<AdventureState> {
  await requireProfile(userId)
  const rule = MISSIONS.find((m) => m.id === code)
  if (!rule) throw new CatalogError(404, 'Misión desconocida')
  const state = await adventureState(userId, now)
  const mission = state.missions.find((m) => m.id === rule.id)!
  if (mission.pending) throw new CatalogError(409, 'Esta misión todavía no está disponible')
  if (mission.claimed) throw new CatalogError(409, 'Ya has recogido esta misión')
  if (!mission.completed) throw new CatalogError(409, 'Todavía no has completado esta misión')
  const period = periodKey(rule.period, localDay(now))
  const inserted = await db.insert(adventureMissionClaims)
    .values({ userId, mission: rule.id, period, xp: rule.xp, claimedAt: now })
    .onConflictDoNothing()
    .returning({ mission: adventureMissionClaims.mission })
  // Las misiones fáciles dan además un sobre de semillas (una vez por misión y periodo).
  if (inserted.length > 0 && (PACK_MISSIONS as readonly string[]).includes(rule.id)) await awardPack(userId, `${rule.id}:${period}`, now)
  return adventureState(userId, now)
}

/**
 * Da un sobre de semillas sin abrir. El mismo `ref` no da dos sobres. Con `seeds` > 0 es una bolsita:
 * al abrirla da exactamente esas semillas, sin extra de suerte (el `amount` del sobre guarda su tamaño).
 */
export async function awardPack(userId: number, ref: string, now: Date, seeds = 0): Promise<boolean> {
  const [existing] = await db.select({ id: adventureEvents.id }).from(adventureEvents)
    .where(and(eq(adventureEvents.userId, userId), eq(adventureEvents.kind, 'seed_pack'), eq(adventureEvents.ref, ref))).limit(1)
  if (existing) return false
  await db.insert(adventureEvents).values({ userId, kind: 'seed_pack', ref, amount: seeds, xp: 0, day: localDay(now), createdAt: now })
  return true
}

export interface PackOpened {
  /** Semillas que ha dado este sobre. */
  seeds: number
  /** Tocó un extra de suerte. */
  bonus: boolean
  state: AdventureState
}

/** POST /aventura/sobres/abrir — abre un sobre y suma sus semillas. */
export async function openPack(userId: number, now = new Date(), random: () => number = Math.random): Promise<PackOpened> {
  await requireProfile(userId)
  const before = await adventureState(userId, now)
  if (before.seeds.packs === 0) throw new CatalogError(409, 'No tienes ningún sobre sin abrir')
  // Los sobres se abren por orden: el siguiente es el que está en la posición de los ya abiertos.
  const [packs, opened] = await Promise.all([
    db.select({ amount: adventureEvents.amount }).from(adventureEvents)
      .where(and(eq(adventureEvents.userId, userId), eq(adventureEvents.kind, 'seed_pack'))).orderBy(adventureEvents.id),
    db.select({ id: adventureEvents.id }).from(adventureEvents)
      .where(and(eq(adventureEvents.userId, userId), eq(adventureEvents.kind, 'seed_pack_opened'))),
  ])
  const bag = packs[opened.length]?.amount ?? 0
  const bonus = bag === 0 && random() < BONUS_CHANCE
  const seeds = bag > 0 ? bag : SEEDS_PER_PACK + (bonus ? BONUS_SEEDS : 0)
  await db.insert(adventureEvents).values({ userId, kind: 'seed_pack_opened', ref: null, amount: seeds, xp: 0, day: localDay(now), createdAt: now })
  return { seeds, bonus, state: await adventureState(userId, now) }
}
