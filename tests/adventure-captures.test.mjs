import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { startFixtureDatabase } from './support/pglite.mjs'

// NM-29 · Caza de especies: catálogo de las 120 especies con más ejemplares, 5 energías
// al día, plantas fuera del catálogo que no suman ni gastan, y aviso de planta cercana.

test('caza de especies', async (t) => {
  const { pg, restore } = await startFixtureDatabase()
  let server
  try {
    const { app } = await import('../src/app.ts')
    server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const base = `http://127.0.0.1:${server.address().port}`

    async function request(path, { method = 'GET', body, cookie } = {}) {
      const headers = {}
      if (body !== undefined) headers['content-type'] = 'application/json'
      if (cookie) headers.cookie = cookie
      const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
      const text = await res.text()
      return { status: res.status, body: text ? JSON.parse(text) : null, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? null }
    }

    // 125 especies: la 1 con 125 ejemplares, la 2 con 124… La 121-125 quedan fuera del catálogo.
    await pg.query(`insert into species (scientific_name, source) select 'Especie ' || lpad(n::text, 3, '0'), 'test' from generate_series(1, 125) n`)
    await pg.query(`insert into plant_locations (species_id, latitude, longitude, source, external_id, source_url)
      select s.id, 39.47 + (s.id * 0.01), -0.37, 'test', s.id || '-' || k, 'https://x'
      from species s cross join lateral generate_series(1, 126 - s.id) k`)
    // Un ejemplar de la especie 7 a unos 100 m del jugador.
    await pg.query(`insert into plant_locations (species_id, latitude, longitude, source, external_id, source_url) values (7, 39.4709, -0.3763, 'test', 'cerca', 'https://x')`)

    const registered = await request('/auth/registro', { method: 'POST', body: { acceptTerms: true, name: 'Lucía', email: 'lucia@ejemplo.es', password: 'contraseña1' } })
    const cookie = registered.cookie

    await t.test('pide perfil de jugador para cazar', async () => {
      assert.equal((await request('/aventura/capturas', { method: 'POST', cookie, body: { speciesId: 1 } })).status, 409)
      await request('/aventura/perfil', { method: 'PUT', cookie, body: { confirm: true, country: 'ES', birthDate: '2000-05-01' } })
    })

    await t.test('el catálogo son las 120 especies con más ejemplares', async () => {
      const res = await request('/aventura/catalogo', { cookie })
      assert.equal(res.status, 200)
      assert.equal(res.body.total, 120)
      assert.equal(res.body.captured, 0)
      assert.deepEqual(res.body.energy, { left: 5, max: 5 })
      assert.equal(res.body.species[0].scientificName, 'Especie 001')
      assert.ok(!res.body.species.some((s) => s.scientificName === 'Especie 121'))
    })

    await t.test('una planta fuera del catálogo no suma ni gasta energía', async () => {
      const res = await request('/aventura/capturas', { method: 'POST', cookie, body: { speciesId: 123 } })
      assert.equal(res.body.status, 'fuera-del-catalogo')
      assert.equal(res.body.xp, 0)
      assert.deepEqual(res.body.energy, { left: 5, max: 5 })
      assert.equal((await request('/aventura/capturas', { method: 'POST', cookie, body: { speciesId: 9999 } })).status, 404)
      assert.equal((await request('/aventura/capturas', { method: 'POST', cookie, body: { speciesId: 'x' } })).status, 400)
    })

    await t.test('acepta el nombre científico de Pl@ntNet', async () => {
      const outside = await request('/aventura/capturas', { method: 'POST', cookie, body: { scientificName: 'Nerium oleander' } })
      assert.equal(outside.body.status, 'fuera-del-catalogo')
      assert.equal(outside.body.speciesId, null)
      assert.equal((await request('/aventura/capturas', { method: 'POST', cookie, body: {} })).status, 400)
    })

    await t.test('cazar una especie nueva da XP, gasta energía y avanza las misiones', async () => {
      const res = await request('/aventura/capturas', { method: 'POST', cookie, body: { scientificName: '  especie   001 ' } })
      assert.equal(res.body.status, 'registrada')
      assert.equal(res.body.speciesId, 1)
      assert.equal(res.body.xp, 15)
      assert.deepEqual(res.body.energy, { left: 4, max: 5 })
      const mission = res.body.state.missions.find((m) => m.id === 'planta-nueva')
      assert.deepEqual([mission.progress, mission.completed], [1, true])
      assert.equal(res.body.state.missions.find((m) => m.id === 'caza-5').progress, 1)
    })

    await t.test('una especie ya registrada no vuelve a contar', async () => {
      const res = await request('/aventura/capturas', { method: 'POST', cookie, body: { speciesId: 1 } })
      assert.equal(res.body.status, 'ya-registrada')
      assert.deepEqual(res.body.energy, { left: 4, max: 5 })
    })

    await t.test('sin energía no se caza más hasta mañana', async () => {
      for (const speciesId of [2, 3, 4, 5]) {
        assert.equal((await request('/aventura/capturas', { method: 'POST', cookie, body: { speciesId } })).body.status, 'registrada')
      }
      const res = await request('/aventura/capturas', { method: 'POST', cookie, body: { speciesId: 6 } })
      assert.equal(res.body.status, 'sin-energia')
      assert.deepEqual(res.body.energy, { left: 0, max: 5 })
      const catalog = await request('/aventura/catalogo', { cookie })
      assert.equal(catalog.body.captured, 5)
      assert.ok(catalog.body.species.find((s) => s.speciesId === 3).captured)
      const state = await request('/aventura/estado', { cookie })
      assert.ok(state.body.missions.find((m) => m.id === 'caza-5').completed)
    })

    await t.test('avisa de la especie sin cazar más cercana', async () => {
      const res = await request('/aventura/cerca?lat=39.47&lon=-0.3763', { cookie })
      assert.equal(res.status, 200)
      assert.equal(res.body.target.speciesId, 7)
      assert.ok(res.body.target.distanceMeters > 80 && res.body.target.distanceMeters < 120)
      const far = await request('/aventura/cerca?lat=40.5&lon=-0.3763', { cookie })
      assert.equal(far.body.target, null)
      assert.equal((await request('/aventura/cerca?lat=abc&lon=1', { cookie })).status, 400)
    })
  } finally {
    server?.close()
    await restore()
  }
})
