// Reglas del modo aventura: niveles, logros, misiones y premios. Todo lo que el jugador
// ve se calcula a partir de sus eventos (tabla adventure_events) y de las misiones que ha
// recogido, con estas tablas fijas. Los textos (nombres, descripciones, títulos con su
// forma «ella/él/neutro») los pone el frontend con sus traducciones: aquí solo van
// identificadores y números.

/**
 * Caza de especies (NM-29). Con false, los logros y
 * misiones que dependen de ella se devuelven como `pending` y no cuentan para nada.
 */
export const CAPTURES_ENABLED = true

export const EVENT_KINDS = ['mode_opened', 'article_read', 'green_area_visited', 'route_completed'] as const
/** Eventos que genera el propio servidor (nunca los envía la app): capturas y economía de semillas. */
export type EventKind = (typeof EVENT_KINDS)[number] | 'capture' | 'photo' | 'seed_pack' | 'seed_pack_opened' | 'seed_spent'

/** XP que da cada evento la primera vez que cuenta (los duplicados no dan nada). */
export const EVENT_XP: Record<EventKind, number> = {
  mode_opened: 0,
  photo: 0,
  article_read: 10,
  green_area_visited: 20,
  route_completed: 40,
  capture: 15,
  seed_pack: 0,
  seed_pack_opened: 0,
  seed_spent: 0,
}

/** XP para pasar del nivel `level` al siguiente: crece 50 por nivel (50, 100, 150…). */
export function xpForNextLevel(level: number): number {
  return 50 * level
}

export function levelFromXp(totalXp: number): { level: number; xpInLevel: number; xpForNext: number } {
  let level = 1
  let rest = totalXp
  while (rest >= xpForNextLevel(level)) {
    rest -= xpForNextLevel(level)
    level += 1
  }
  return { level, xpInLevel: rest, xpForNext: xpForNextLevel(level) }
}

/** Resumen de lo que ha hecho el jugador, la base de logros y misiones. */
export interface Stats {
  greenAreas: number
  articles: number
  routes: number
  walkedMeters: number
  fastRoute: boolean
  earlyRoute: boolean
  bestStreak: number
  species: number
  level: number
  achievements: number
}

export type AchievementCategory = 'exploracion' | 'coleccion' | 'constancia' | 'distancia'
export type RewardType = 'title' | 'frame' | 'background' | 'melody'

export interface AchievementRule {
  id: string
  category: AchievementCategory
  goal: number
  reward: string
  needsCaptures?: boolean
  progress: (stats: Stats) => number
}

const DISTANCE_BADGES: [string, number, string][] = [
  ['semilla', 5, 'brote-verde'],
  ['plantula', 10, 'hojas-de-palmera'],
  ['arbusto', 50, 'huerta-valenciana'],
  ['arbol-joven', 100, 'raiz-firme'],
  ['secuoya', 500, 'corona-de-secuoya'],
]

export const ACHIEVEMENTS: AchievementRule[] = [
  { id: 'explorador', category: 'exploracion', goal: 5, reward: 'exploradora-del-turia', progress: (s) => s.greenAreas },
  // Una ruta de al menos 2 km en 20 minutos o menos.
  { id: 'superveloz', category: 'exploracion', goal: 1, reward: 'viento-veloz', progress: (s) => (s.fastRoute ? 1 : 0) },
  { id: 'lectora-curiosa', category: 'exploracion', goal: 5, reward: 'sabia-de-valencia', progress: (s) => s.articles },
  { id: 'cazador', category: 'coleccion', goal: 10, reward: 'cazadora-de-plantas', needsCaptures: true, progress: (s) => s.species },
  { id: 'botanico', category: 'coleccion', goal: 30, reward: 'herbario', needsCaptures: true, progress: (s) => s.species },
  { id: 'leyenda', category: 'coleccion', goal: 120, reward: 'leyenda-del-turia', needsCaptures: true, progress: (s) => s.species },
  { id: 'racha', category: 'constancia', goal: 7, reward: 'paseo-por-el-turia', progress: (s) => s.bestStreak },
  // Una ruta terminada antes de las 8:00 (hora de Valencia).
  { id: 'madrugador', category: 'constancia', goal: 1, reward: 'amanecer-con-pajaros', progress: (s) => (s.earlyRoute ? 1 : 0) },
  // Escala de distancia: km caminados en rutas, de semilla a secuoya (el progreso va en km).
  ...DISTANCE_BADGES.map(([id, km, reward]): AchievementRule => ({
    id, category: 'distancia', goal: km, reward, progress: (s) => Math.floor(s.walkedMeters / 1000),
  })),
]

export interface RewardRule {
  id: string
  type: RewardType
  /** Logro que lo desbloquea, o nivel mínimo si se gana subiendo de nivel. */
  achievement?: string
  level?: number
}

export const REWARDS: RewardRule[] = [
  ...ACHIEVEMENTS.map((a): RewardRule => ({ id: a.reward, type: rewardType(a.reward), achievement: a.id })),
  { id: 'atardecer-en-la-albufera', type: 'background', level: 2 },
]

function rewardType(id: string): RewardType {
  if (['viento-veloz', 'hojas-de-palmera', 'herbario', 'corona-de-secuoya'].includes(id)) return 'frame'
  if (['huerta-valenciana'].includes(id)) return 'background'
  if (['paseo-por-el-turia', 'amanecer-con-pajaros'].includes(id)) return 'melody'
  return 'title'
}

export type MissionPeriod = 'diaria' | 'semanal' | 'aventurero'

/** Lo que el jugador ha hecho dentro del periodo de una misión. */
export interface PeriodStats {
  modeOpened: number
  routes: number
  greenAreas: number
  articles: number
  captures: number
  newSpecies: number
}

export interface MissionRule {
  id: string
  period: MissionPeriod
  goal: number
  xp: number
  icon: 'leaf' | 'star' | 'route' | 'book'
  needsCaptures?: boolean
  progress: (period: PeriodStats, stats: Stats) => number
}

export const MISSIONS: MissionRule[] = [
  { id: 'caza-5', period: 'diaria', goal: 5, xp: 50, icon: 'leaf', needsCaptures: true, progress: (p) => p.captures },
  { id: 'abre-aventura', period: 'diaria', goal: 1, xp: 10, icon: 'star', progress: (p) => p.modeOpened },
  { id: 'ruta-botanica', period: 'diaria', goal: 1, xp: 40, icon: 'route', progress: (p) => p.routes },
  { id: 'planta-nueva', period: 'diaria', goal: 1, xp: 30, icon: 'leaf', needsCaptures: true, progress: (p) => p.newSpecies },
  { id: 'caza-20', period: 'semanal', goal: 20, xp: 200, icon: 'leaf', needsCaptures: true, progress: (p) => p.captures },
  { id: 'rutas-3', period: 'semanal', goal: 3, xp: 150, icon: 'route', progress: (p) => p.routes },
  { id: 'zonas-2', period: 'semanal', goal: 2, xp: 100, icon: 'route', progress: (p) => p.greenAreas },
  { id: 'articulos-2', period: 'semanal', goal: 2, xp: 100, icon: 'book', progress: (p) => p.articles },
  { id: 'nivel-10', period: 'aventurero', goal: 10, xp: 300, icon: 'star', progress: (_p, s) => s.level },
  { id: 'registra-10', period: 'aventurero', goal: 10, xp: 250, icon: 'leaf', needsCaptures: true, progress: (_p, s) => s.species },
  { id: 'logros-5', period: 'aventurero', goal: 5, xp: 200, icon: 'star', progress: (_p, s) => s.achievements },
]

// --- Fechas en hora de Valencia -----------------------------------------------------

const TIME_ZONE = 'Europe/Madrid'

/** Día local (AAAA-MM-DD) de un instante. */
export function localDay(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
}

/** Hora local (0-23) de un instante. */
export function localHour(date: Date): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(date))
}

/** Semana ISO (AAAA-Www) de un día AAAA-MM-DD. */
export function isoWeek(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  const weekday = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - weekday)
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** Clave del periodo de una misión para el día dado. */
export function periodKey(period: MissionPeriod, day: string): string {
  if (period === 'diaria') return day
  if (period === 'semanal') return isoWeek(day)
  return 'siempre'
}

/** Mayor número de días seguidos de una lista de días AAAA-MM-DD. */
export function longestStreak(days: string[]): number {
  const sorted = [...new Set(days)].sort()
  let best = 0
  let run = 0
  let previous: number | null = null
  for (const day of sorted) {
    const time = Date.parse(`${day}T00:00:00Z`)
    run = previous !== null && time - previous === 86_400_000 ? run + 1 : 1
    best = Math.max(best, run)
    previous = time
  }
  return best
}

/** Herramientas de prueba (POST /aventura/pruebas): solo con NM_PRUEBAS_AVENTURA=1, que pone dev:local. */
export function testToolsEnabled(): boolean {
  return process.env.NM_PRUEBAS_AVENTURA === '1'
}

// --- Sobres de semillas -----------------------------------------------------------------
// Las misiones fáciles (leer, visitar parques, hacer rutas) dan un sobre al recogerlas. El primero
// desbloquea la caza con zona brillante. Cada sobre da SEEDS_PER_PACK semillas y a veces algunas más.
// Cada caza con semillas gasta SEEDS_PER_HUNT y no gasta la energía diaria.

export const PACK_MISSIONS = ['articulos-2', 'zonas-2', 'rutas-3', 'ruta-botanica'] as const
export const SEEDS_PER_PACK = 5
export const BONUS_SEEDS = 3
export const BONUS_CHANCE = 0.2
export const SEEDS_PER_HUNT = 5
/** Semillas de la bolsita (un sobre pequeño, sin extra) que se regala al encontrar por primera vez una planta de una ruta. */
export const SEEDS_PER_ROUTE_FIND = 3

export interface SeedsView {
  /** Ya ha ganado algún sobre: la caza con zona brillante está disponible. */
  unlocked: boolean
  /** Sobres sin abrir (incluye las bolsitas). */
  packs: number
  /** De los sobres sin abrir, cuántos son bolsitas pequeñas de SEEDS_PER_ROUTE_FIND semillas (el resto son de SEEDS_PER_PACK). */
  bags: number
  /** Semillas disponibles. */
  seeds: number
  /** Semillas que cuesta cada caza. */
  perHunt: number
}

/** Semillas y sobres a partir de los eventos del jugador (son pocas filas por jugador). */
export function seedsFromEvents(events: { kind: string; amount: number }[]): SeedsView {
  const earned = events.filter((e) => e.kind === 'seed_pack').length
  const opened = events.filter((e) => e.kind === 'seed_pack_opened')
  const gained = opened.reduce((sum, e) => sum + e.amount, 0)
  const spent = events.filter((e) => e.kind === 'seed_spent').reduce((sum, e) => sum + e.amount, 0)
  // Los sobres se abren por orden de llegada: los sin abrir son los últimos.
  const waiting = events.filter((e) => e.kind === 'seed_pack').slice(opened.length)
  return { unlocked: earned > 0, packs: Math.max(0, earned - opened.length), bags: waiting.filter((e) => e.amount > 0).length, seeds: Math.max(0, gained - spent), perHunt: SEEDS_PER_HUNT }
}
