// Backend en local CON los datos reales de Neon, sin red.
//
//   npm run dev:snapshot
//
// Carga data/naturemaps-pglite.tar.gz (snapshot PGlite trackeado en el repo) y
// desvía el driver de Neon a esa base en memoria. No consulta Neon ni descarga
// nada del geoportal: arranca con las 15 tablas y los 436.766 filas del día en
// que se generó el snapshot, más las migraciones posteriores (usuarios, clases y
// condiciones del login, modo aventura), una clase de demostración y una jugadora del modo
// aventura (jugadora@naturemaps.test / naturemaps) con el panel de pruebas. Para actualizarlo: npm run db:snapshot.
import { readFile } from 'node:fs/promises'
import { startFixtureDatabase } from '../tests/support/pglite.mjs'

const meta = JSON.parse(await readFile(new URL('../data/snapshot-meta.json', import.meta.url), 'utf8'))
const snapshot = new Blob([await readFile(new URL('../data/naturemaps-pglite.tar.gz', import.meta.url))])

console.log('Cargando snapshot local de PGlite…')
await startFixtureDatabase(undefined, { snapshot })
console.log(`Datos de ${meta.origen} capturados el ${new Date(meta.generadoEn).toLocaleString('es-ES')}.`)

// Login: profesor, clase y alumna de prueba, como en dev:local (no hay panel de profesor todavía).
const { seedDemoClass } = await import('../src/db/seedDemoClass.ts')
console.log(`Clase de demostración para el login: ${await seedDemoClass()}.`)

// Modo aventura: jugadora con progreso a medias y panel de pruebas (simular rutas, desbloquear
// logros, empezar de cero), como en dev:local. Nunca se activa fuera de los scripts de desarrollo.
process.env.NM_PRUEBAS_AVENTURA = '1'
const { seedDemoPlayer } = await import('../src/services/adventureTestTools.ts')
console.log(`Jugadora de prueba del modo aventura: ${await seedDemoPlayer()}.`)

const { app } = await import('../src/app.ts')
const port = Number(process.env.PORT) || 3000
app.listen(port, () => {
  console.log(`\nBackend local en http://localhost:${port} (base en memoria, sin red; Ctrl+C para cerrar).`)
  console.log('Arranca el frontend con VITE_API_URL apuntando a esta dirección (es el valor por defecto).')
  console.log('Modo aventura: jugadora@naturemaps.test / naturemaps, con el panel de pruebas activado.')
})
