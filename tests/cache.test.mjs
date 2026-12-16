import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { neonConfig } from '@neondatabase/serverless'
import { startFixtureDatabase } from './support/pglite.mjs'

test('caché en memoria y cabeceras HTTP reducen >50x las consultas a Neon', async () => {
  const { pg, restore } = await startFixtureDatabase()
  let dbCalls = 0
  const wrappedFetch = neonConfig.fetchFunction
  neonConfig.fetchFunction = async (url, init) => {
    dbCalls += 1
    return wrappedFetch(url, init)
  }

  const { app } = await import('../src/app.ts')
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const root = `http://127.0.0.1:${server.address().port}`

  try {
    const publicEndpoints = [
      '/species?lang=es',
      '/green-areas',
      '/trees/nearby?lat=39.4699&lon=-0.3763&radius=1000&lang=es',
      '/pois/nearby?lat=39.4699&lon=-0.3763&radius=1000&lang=es&detail=lite',
      '/editorial?lang=es',
      '/sources',
      '/sponsors',
    ]

    // 1. Primera ronda en frío: rellena cachés y comprueba Cache-Control público.
    for (const path of publicEndpoints) {
      const res = await fetch(root + path)
      assert.equal(res.status, 200, `Expected 200 for ${path}`)
      const cc = res.headers.get('cache-control') ?? ''
      assert.match(cc, /public/, `Expected public Cache-Control for ${path}, got: ${cc}`)
      assert.match(cc, /s-maxage=3600/, `Expected s-maxage=3600 for ${path}, got: ${cc}`)
    }
    // /routes no debe llevar caché CDN pública porque depende de la sesión del usuario.
    const routesRes = await fetch(root + '/routes')
    assert.equal(routesRes.status, 200)
    assert.equal(routesRes.headers.get('cache-control'), null)

    const coldCalls = dbCalls
    assert.ok(coldCalls > 0, 'Expected at least 1 DB call on cold cache')

    // 2. 60 peticiones repetidas (incluyendo concurrencia) sobre todos los catálogos + /routes:
    // deben servirse con 0 consultas adicionales a Neon (>60x de reducción).
    const allEndpoints = [...publicEndpoints, '/routes']
    await Promise.all(
      Array.from({ length: 60 }, (_, i) => fetch(root + allEndpoints[i % allEndpoints.length])),
    )
    assert.equal(dbCalls, coldCalls, `Expected 0 extra DB calls on cached hits, got ${dbCalls - coldCalls}`)

    // 3. Coordenadas ligeramente distintas dentro de la misma celda (~5 m) comparten caché.
    const nearRes = await fetch(root + '/trees/nearby?lat=39.46991&lon=-0.37631&radius=1000&lang=es')
    assert.equal(nearRes.status, 200)
    const nearBody = await nearRes.json()
    assert.equal(nearBody.center.latitude, 39.46991)
    assert.equal(dbCalls, coldCalls, 'Nearby coords within 11m cell should reuse cache')
  } finally {
    server.close()
    restore()
    await pg.close()
  }
})
