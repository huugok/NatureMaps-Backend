import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { startFixtureDatabase } from './support/pglite.mjs'

// Validación de PUT /routes/:id y DELETE /routes/:id con propiedad real (user_id + is_admin).
// Valhalla nunca se llama de verdad (respuesta simulada).

const STOP = (n, name = 'Parada') => ({ kind: 'planta', id: n, name, latitude: 39.4 + n / 1000, longitude: -0.37, speciesId: null })

test('PUT /routes/:id y DELETE /routes/:id: validación, auth y propiedad', async (t) => {
  const { pg, restore } = await startFixtureDatabase()
  try {
    process.env.VALHALLA_URL = 'https://valhalla.test'
    const originalFetch = globalThis.fetch
    let valhallaCalls = 0
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.hostname === '127.0.0.1') return originalFetch(input, init)
      valhallaCalls++
      return Response.json({ trip: { status: 0, summary: { length: 0.001, time: 1 },
        legs: [{ shape: `_a~iF~}~f@_ibE~hbE`, summary: { length: 0.001, time: 1 } }] } })
    }

    const { app } = await import('../src/app.ts')
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const root = `http://127.0.0.1:${server.address().port}`
    t.after(() => new Promise((resolve) => server.close(resolve)))

    async function register(name, email) {
      const res = await originalFetch(`${root}/auth/registro`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ acceptTerms: true, name, email, password: 'contraseña1' }),
      })
      assert.equal(res.status, 201)
      return {
        user: (await res.json()).user,
        cookie: res.headers.get('set-cookie').split(';')[0],
      }
    }

    const owner = await register('Dueña', 'duena@ejemplo.es')
    const other = await register('Otro', 'otro@ejemplo.es')

    async function insertRoute(name, origen, userId, shape = 'circular') {
      const r = await pg.query(`insert into routes (name, theme, shape, length_category, distance_meters, duration_seconds,
        start_latitude, start_longitude, description, stops, path, origen, user_id)
        values ($1,'botanica',$4,'corta',1,1,0,0,'desc','[]','[[0,0],[0,0]]',$2,$3) returning id`, [name, origen, userId, shape])
      return r.rows[0].id
    }
    const usuarioId = await insertRoute('Propia', 'Usuario', owner.user.id)
    const predetId = await insertRoute('Catalogo', 'Predeterminado', 1)

    const put = (id, body, cookie) => originalFetch(`${root}/routes/${id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    })
    const del = (id, cookie) => originalFetch(`${root}/routes/${id}`, {
      method: 'DELETE',
      headers: cookie ? { cookie } : undefined,
    })
    const valid = { name: 'Mi ruta', theme: 'botanica', description: 'desc', stops: [STOP(1), STOP(2)] }

    await t.test('sin cookie devuelve 401 en PUT y DELETE', async () => {
      assert.equal((await put(usuarioId, valid)).status, 401)
      assert.equal((await del(usuarioId)).status, 401)
    })
    await t.test('orden 404 -> 403 -> 400: inexistente 404 y ajena/catálogo 403 incluso con body inválido', async () => {
      assert.equal((await put(999999, { name: '' }, owner.cookie)).status, 404)
      assert.equal((await put(predetId, { name: '' }, owner.cookie)).status, 403)
      assert.equal((await put(usuarioId, { name: '' }, other.cookie)).status, 403)
    })
    await t.test('descripción obligatoria no vacía (400)', async () => {
      assert.equal((await put(usuarioId, { ...valid, description: '' }, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, description: '   ' }, owner.cookie)).status, 400)
      const { description, ...sinDesc } = valid
      assert.equal((await put(usuarioId, sinDesc, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, description: 123 }, owner.cookie)).status, 400)
    })
    await t.test('latitude/longitude numéricas y acotadas (400)', async () => {
      assert.equal((await put(usuarioId, { ...valid, stops: [STOP(1), { ...STOP(2), latitude: 'x' }] }, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, stops: [STOP(1), { ...STOP(2), longitude: NaN }] }, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, stops: [STOP(1), { ...STOP(2), latitude: 91 }] }, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, stops: [STOP(1), { ...STOP(2), latitude: null }] }, owner.cookie)).status, 400)
    })
    await t.test('nombre/tema/paradas/kind/id/name/speciesId validados (400)', async () => {
      assert.equal((await put(usuarioId, { ...valid, name: '' }, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, theme: 'otro' }, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, shape: 'invalida' }, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, stops: [STOP(1)] }, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, stops: [STOP(1), { ...STOP(2), kind: 'x' }] }, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, stops: [STOP(1), { ...STOP(2), name: ' ' }] }, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, stops: [STOP(1), { ...STOP(2), id: 'x' }] }, owner.cookie)).status, 400)
      assert.equal((await put(usuarioId, { ...valid, stops: [STOP(1), { ...STOP(2), speciesId: 'x' }] }, owner.cookie)).status, 400)
    })
    await t.test('válida persiste descripción no vacía (200)', async () => {
      const res = await put(usuarioId, valid, owner.cookie)
      assert.equal(res.status, 200)
      const body = await res.json()
      assert.equal(body.description, 'desc')
      assert.equal(body.origin, 'Usuario')
      assert.equal(body.userId, owner.user.id)
    })
    await t.test('nombre repetido en PUT devuelve 409 sin llamar a Valhalla', async () => {
      const callsBefore = valhallaCalls
      const res = await put(usuarioId, { ...valid, name: 'Catalogo' }, owner.cookie)
      assert.equal(res.status, 409)
      assert.equal(valhallaCalls, callsBefore)
    })
    await t.test('shape: mantiene el existente si se omite y actualiza circular/lineal cerrando o abriendo anillo', async () => {
      // routeChain pide tramos en serie; nº de llamadas = waypoints - 1.
      const circ = await insertRoute('Circ', 'Usuario', owner.user.id, 'circular')
      valhallaCalls = 0
      const r1 = await put(circ, { ...valid, name: 'Circular' }, owner.cookie)
      assert.equal(r1.status, 200)
      assert.equal(valhallaCalls, valid.stops.length, 'circular: stops + 1 cierre → stops tramos')
      assert.equal((await r1.json()).shape, 'circular')

      valhallaCalls = 0
      const r1ToLin = await put(circ, { ...valid, name: 'Circular a Lineal', shape: 'lineal' }, owner.cookie)
      assert.equal(r1ToLin.status, 200)
      assert.equal(valhallaCalls, valid.stops.length - 1, 'cambio a lineal: sin cierre → stops-1 tramos')
      assert.equal((await r1ToLin.json()).shape, 'lineal')

      const lin = await insertRoute('Lin', 'Usuario', owner.user.id, 'lineal')
      valhallaCalls = 0
      const r2 = await put(lin, { ...valid, name: 'Lineal' }, owner.cookie)
      assert.equal(r2.status, 200)
      assert.equal(valhallaCalls, valid.stops.length - 1, 'lineal: sin cierre → stops-1 tramos')
      assert.equal((await r2.json()).shape, 'lineal')

      valhallaCalls = 0
      const r2ToCirc = await put(lin, { ...valid, name: 'Lineal a Circular', shape: 'circular' }, owner.cookie)
      assert.equal(r2ToCirc.status, 200)
      assert.equal(valhallaCalls, valid.stops.length, 'cambio a circular: cierra anillo → stops tramos')
      assert.equal((await r2ToCirc.json()).shape, 'circular')
    })

    await t.test('DELETE: 204 borra la propia, 403 ajena o catálogo, 404 inexistente', async () => {
      const propia = await insertRoute('Borrar', 'Usuario', owner.user.id)
      assert.equal((await del(propia, other.cookie)).status, 403)
      const res = await del(propia, owner.cookie)
      assert.equal(res.status, 204)
      assert.equal((await pg.query('select count(*)::int n from routes where id = $1', [propia])).rows[0].n, 0)

      assert.equal((await del(predetId, owner.cookie)).status, 403)
      assert.equal((await del(999999, owner.cookie)).status, 404)
    })
  } finally { await restore(); await pg.close() }
})
