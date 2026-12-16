// Caché TTL + LRU en memoria con deduplicación de peticiones concurrentes
// (thundering herd). Pensada para catálogos de solo lectura y rutas sobre Neon:
// evita repetir consultas SQL idénticas y reduce drásticamente el egress.

const resetters = new Set<() => void>()

export function registerCacheReset(reset: () => void): void {
  resetters.add(reset)
}

/** Vacía todas las cachés de catálogo en memoria (tests y recarga manual). */
export function clearAllCatalogCaches(): void {
  for (const reset of resetters) reset()
}

export interface TtlCache<T> {
  getOrLoad(key: string, loader: () => Promise<T>): Promise<T>
  delete(key: string): void
  clear(): void
  size(): number
}

export function createTtlCache<T>(ttlMs: number, maxEntries = 250): TtlCache<T> {
  const entries = new Map<string, { value: T; expiresAt: number }>()
  const inFlight = new Map<string, Promise<T>>()

  const clear = () => {
    entries.clear()
    inFlight.clear()
  }

  registerCacheReset(clear)

  return {
    async getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
      const now = Date.now()
      const hit = entries.get(key)
      if (hit && hit.expiresAt > now) {
        // LRU: mover al final para conservar las claves más consultadas.
        entries.delete(key)
        entries.set(key, hit)
        return hit.value
      }
      if (hit) entries.delete(key)

      const pending = inFlight.get(key)
      if (pending) return pending

      const promise = loader()
        .then((value) => {
          if (entries.size >= maxEntries) {
            const oldestKey = entries.keys().next().value
            if (oldestKey !== undefined) entries.delete(oldestKey)
          }
          entries.set(key, { value, expiresAt: Date.now() + ttlMs })
          return value
        })
        .finally(() => {
          inFlight.delete(key)
        })

      inFlight.set(key, promise)
      return promise
    },

    delete(key: string): void {
      entries.delete(key)
      inFlight.delete(key)
    },

    clear,

    size(): number {
      return entries.size
    },
  }
}
