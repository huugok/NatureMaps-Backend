// A source-local parsing rule, not global taxonomic identity or a GBIF match.
export function toBinomialName(name: string): string | null {
  return name.trim().replace(/\s+/g, ' ')
    .match(/^([A-Z][a-z]+ [a-z][a-z-]+)(?:$|\s+(?:['"‘’].+['"‘’]|hembra|macho)$)/u)?.[1] ?? null
}

/** Clave para comparar nombres de fuentes distintas: sin «×», cultivar ni sexo del ejemplar. */
export function matchKey(name: string): string {
  return name.toLowerCase()
    .replace(/'[^']*'/g, ' ')
    .replace(/×|\sx\s/g, ' ')
    .replace(/\s(hembra|macho)\s*$/, ' ')
    .trim().replace(/\s+/g, ' ')
}

/** Nombres que para el juego son la misma planta que otra del inventario (sinónimos y el naranjo). */
export const SAME_PLANT: Record<string, string> = {
  'citrus sinensis': 'citrus aurantium',
  'sophora japonica': 'styphnolobium japonicum',
}
