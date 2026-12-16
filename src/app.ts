import cors from 'cors'
import express from 'express'
import plantsRouter from './routes/plants.js'
import { treesRouter } from './routes/trees.js'
import { speciesRouter } from './routes/species.js'
import { sourcesRouter } from './routes/sources.js'
import { poisRouter } from './routes/pois.js'
import { routesRouter } from './routes/routes.js'
import { sponsorsRouter } from './routes/sponsors.js'
import { greenAreasRouter } from './routes/greenAreas.js'
import { editorialRouter } from './routes/editorial.js'
import { authRouter } from './routes/auth.js'
import { classesRouter } from './routes/classes.js'
import { meRouter } from './routes/me.js'
import { adventureRouter } from './routes/adventure.js'
import { educativoRouter } from './routes/educativo.js'

export const app = express()

// La sesión viaja en una cookie: solo los orígenes de CORS_ORIGINS reciben respuestas
// con credenciales. El resto sigue con el CORS abierto de siempre (sin cookies), así que
// la API pública no cambia y otra web no puede actuar con la sesión del usuario.
const DEFAULT_ORIGINS = 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173'
const allowedOrigins = new Set(
  (process.env.CORS_ORIGINS ?? DEFAULT_ORIGINS).split(',').map((origin) => origin.trim()).filter(Boolean),
)

app.use(cors((req, callback) => {
  const origin = req.headers.origin
  callback(null, origin && allowedOrigins.has(origin) ? { origin, credentials: true } : { origin: '*' })
}))
// Cabeceras HTTP de caché para catálogos públicos de solo lectura: permite que
// Vercel Edge CDN (s-maxage) y el navegador (max-age) sirvan respuestas sin
// volver a consultar Neon. Las rutas de usuario/sesión no llevan esta cabecera.
const PUBLIC_CATALOG_CACHE = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400'
function cachePublicCatalog(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (req.method === 'GET') res.setHeader('Cache-Control', PUBLIC_CATALOG_CACHE)
  next()
}

app.use(express.json())
app.use('/auth', authRouter)
app.use('/classes', classesRouter)
app.use('/me', meRouter)
app.use('/aventura', adventureRouter)
app.use('/educativo', educativoRouter)
app.use('/plants', plantsRouter)
app.use('/trees', cachePublicCatalog, treesRouter)
app.use('/species', cachePublicCatalog, speciesRouter)
app.use('/sources', cachePublicCatalog, sourcesRouter)
app.use('/pois', cachePublicCatalog, poisRouter)
app.use('/routes', routesRouter)
app.use('/sponsors', cachePublicCatalog, sponsorsRouter)
app.use('/green-areas', cachePublicCatalog, greenAreasRouter)
app.use('/editorial', cachePublicCatalog, editorialRouter)

// Página de prueba para identificar plantas desde el navegador.
app.get('/probar', (_req, res) => {
  res.sendFile('identificar.html', { root: 'public' })
})

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' })
})
