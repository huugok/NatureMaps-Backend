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
    // Fotos: las especies 1-110 tienen; la 111-120 del catálogo no (en Mi colección saldrían en blanco).
    await pg.query(`insert into species_enrichments (species_id, source, language, source_url, extract, image_url, image_source_url, image_author, image_license, image_license_url, image_attribution)
      select n, 'WIKIPEDIA', 'es', 'https://x', 'Texto', 'https://x/' || n || '.jpg', 'https://x', 'Autora', 'CC BY', 'https://x', 'Autora, CC BY' from generate_series(1, 110) n`)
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

    await t.test('el nombre casa aunque Pl@ntNet añada «×» o el cultivar', async () => {
      const { matchKey } = await import('../src/services/taxonomyNames.ts')
      assert.equal(matchKey('Citrus × aurantium'), 'citrus aurantium')
      assert.equal(matchKey('Citrus x aurantium'), 'citrus aurantium')
      assert.equal(matchKey("Morus alba 'Fruitless'"), 'morus alba')
      assert.equal(matchKey('Phoenix dactylifera hembra'), 'phoenix dactylifera')
    })

    await t.test('cazar una especie nueva da XP, gasta energía y avanza las misiones', async () => {
      const res = await request('/aventura/capturas', { method: 'POST', cookie, body: { scientificName: '  especie   001 ' } })
      assert.equal(res.body.status, 'registrada')
      assert.equal(res.body.speciesId, 1)
      assert.equal(res.body.xp, 15)
      assert.deepEqual(res.body.energy, { left: 4, max: 5 })
      const mission = res.body.state.missions.find((m) => m.id === 'planta-nueva')
      assert.deepEqual([mission.progress, mission.completed], [1, true])
      // Las dos fotos de fuera del catálogo también cuentan para «Caza 5 plantas».
      assert.equal(res.body.state.missions.find((m) => m.id === 'caza-5').progress, 3)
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
      assert.deepEqual(catalog.body.photographed.map((s) => s.speciesId), [123, null, 6])
      assert.equal(catalog.body.photographed[1].scientificName, 'Nerium oleander')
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

    await t.test('la caza de prueba (dev:local/dev:snapshot) usa el camino de la cámara', async () => {
      const other = await request('/auth/registro', { method: 'POST', body: { acceptTerms: true, name: 'Prueba', email: 'prueba-caza@ejemplo.es', password: 'contraseña1' } })
      await request('/aventura/perfil', { method: 'PUT', cookie: other.cookie, body: { confirm: true, country: 'ES', birthDate: '2000-05-01' } })
      assert.equal((await request('/aventura/pruebas', { method: 'POST', cookie: other.cookie, body: { action: 'caza' } })).status, 404)
      process.env.NM_PRUEBAS_AVENTURA = '1'
      try {
        const res = await request('/aventura/pruebas', { method: 'POST', cookie: other.cookie, body: { action: 'caza' } })
        assert.equal(res.status, 200, JSON.stringify(res.body))
        assert.equal(res.body.recorded, true)
        assert.equal(res.body.xp, 15)
        const mission = res.body.state.missions.find((m) => m.id === 'planta-nueva')
        assert.deepEqual([mission.progress, mission.completed], [1, true])
        for (let i = 0; i < 4; i++) await request('/aventura/pruebas', { method: 'POST', cookie: other.cookie, body: { action: 'caza' } })
        const tired = await request('/aventura/pruebas', { method: 'POST', cookie: other.cookie, body: { action: 'caza' } })
        assert.equal(tired.status, 409)
        assert.match(tired.body.error, /energía/i)
        const state = await request('/aventura/estado', { cookie: other.cookie })
        assert.ok(state.body.missions.find((m) => m.id === 'caza-5').completed)
      } finally {
        delete process.env.NM_PRUEBAS_AVENTURA
      }
    })

    await t.test('«Dar todos los premios» solo marca como cazadas las especies que tienen foto', async () => {
      const user = await request('/auth/registro', { method: 'POST', body: { acceptTerms: true, name: 'Todo', email: 'todo@ejemplo.es', password: 'contraseña1' } })
      await request('/aventura/perfil', { method: 'PUT', cookie: user.cookie, body: { confirm: true, country: 'ES', birthDate: '2000-05-01' } })
      process.env.NM_PRUEBAS_AVENTURA = '1'
      try {
        const res = await request('/aventura/pruebas', { method: 'POST', cookie: user.cookie, body: { action: 'todo' } })
        assert.equal(res.status, 200, JSON.stringify(res.body))
        const catalog = await request('/aventura/catalogo', { cookie: user.cookie })
        const captured = catalog.body.species.filter((s) => s.captured)
        assert.equal(captured.length, 110)
        assert.ok(captured.every((s) => Number(s.scientificName.slice(-3)) <= 110))
        assert.ok(catalog.body.species.filter((s) => !s.captured).every((s) => Number(s.scientificName.slice(-3)) > 110))
      } finally {
        delete process.env.NM_PRUEBAS_AVENTURA
      }
    })

    await t.test('sobres de semillas: abrir, cazar con semillas sin gastar energía y no perder nada si falla', async () => {
      const user = await request('/auth/registro', { method: 'POST', body: { acceptTerms: true, name: 'Semillas', email: 'semillas@ejemplo.es', password: 'contraseña1' } })
      await request('/aventura/perfil', { method: 'PUT', cookie: user.cookie, body: { confirm: true, country: 'ES', birthDate: '2000-05-01' } })
      const hunt = (body) => request('/aventura/caza', { method: 'POST', cookie: user.cookie, body })
      const seeds = async () => (await request('/aventura/estado', { cookie: user.cookie })).body.seeds

      assert.deepEqual(await seeds(), { unlocked: false, packs: 0, bags: 0, seeds: 0, perHunt: 5 })
      assert.equal((await request('/aventura/sobres/abrir', { method: 'POST', cookie: user.cookie })).status, 409)
      assert.equal((await hunt({ targetSpeciesId: 20, speciesId: 20 })).body.status, 'sin-semillas')

      process.env.NM_PRUEBAS_AVENTURA = '1'
      try {
        const given = await request('/aventura/pruebas', { method: 'POST', cookie: user.cookie, body: { action: 'sobre' } })
        assert.equal(given.status, 200, JSON.stringify(given.body))
        assert.deepEqual(given.body.state.seeds, { unlocked: true, packs: 1, bags: 0, seeds: 0, perHunt: 5 })
      } finally {
        delete process.env.NM_PRUEBAS_AVENTURA
      }

      const opened = await request('/aventura/sobres/abrir', { method: 'POST', cookie: user.cookie })
      assert.equal(opened.status, 200, JSON.stringify(opened.body))
      assert.ok(opened.body.seeds === 5 || opened.body.seeds === 8)
      assert.deepEqual(opened.body.state.seeds, { unlocked: true, packs: 0, bags: 0, seeds: opened.body.seeds, perHunt: 5 })
      assert.equal((await request('/aventura/sobres/abrir', { method: 'POST', cookie: user.cookie })).status, 409)

      // Otra planta distinta a la del encuentro: no coincide y no se pierde nada.
      const wrong = await hunt({ targetSpeciesId: 20, speciesId: 21 })
      assert.equal(wrong.body.status, 'no-coincide')
      assert.equal(wrong.body.state.seeds.seeds, opened.body.seeds)

      // La correcta: se captura, cuesta 5 semillas y la energía diaria queda intacta.
      const right = await hunt({ targetSpeciesId: 20, speciesId: 20 })
      assert.equal(right.body.status, 'registrada', JSON.stringify(right.body))
      assert.equal(right.body.xp, 15)
      assert.equal(right.body.state.seeds.seeds, opened.body.seeds - 5)
      assert.equal(right.body.energy.left, 5)
      assert.equal((await hunt({ targetSpeciesId: 20, speciesId: 20 })).body.status, 'ya-registrada')
    })

    await t.test('pistas con semillas: dirección, zona y ubicación exacta cuestan semillas', async () => {
      const user = await request('/auth/registro', { method: 'POST', body: { acceptTerms: true, name: 'Pistas', email: 'pistas@ejemplo.es', password: 'contraseña1' } })
      await request('/aventura/perfil', { method: 'PUT', cookie: user.cookie, body: { confirm: true, country: 'ES', birthDate: '2000-05-01' } })
      const hint = (body) => request('/aventura/pistas', { method: 'POST', cookie: user.cookie, body })

      // Sin semillas no hay pistas.
      assert.equal((await hint({ speciesId: 20, level: 'zona' })).status, 409)

      process.env.NM_PRUEBAS_AVENTURA = '1'
      try {
        await request('/aventura/pruebas', { method: 'POST', cookie: user.cookie, body: { action: 'sobre' } })
      } finally {
        delete process.env.NM_PRUEBAS_AVENTURA
      }
      const opened = await request('/aventura/sobres/abrir', { method: 'POST', cookie: user.cookie })
      const start = opened.body.seeds

      assert.equal((await hint({ speciesId: 20, level: 'otra' })).status, 400)
      assert.equal((await hint({ speciesId: 20, level: 'direccion' })).status, 400, 'la dirección necesita dónde está la jugadora')
      const direction = await hint({ speciesId: 20, level: 'direccion', latitude: 39.47, longitude: -0.376 })
      assert.equal(direction.status, 200, JSON.stringify(direction.body))
      assert.ok(direction.body.hint.bearing >= 0 && direction.body.hint.bearing <= 360)
      assert.ok(direction.body.hint.distanceMeters % 100 === 0)
      assert.equal(direction.body.state.seeds.seeds, start - 1)

      const zone = await hint({ speciesId: 20, level: 'zona' })
      assert.equal(zone.status, 200, JSON.stringify(zone.body))
      assert.equal(zone.body.hint.zone.radiusMeters, 250)
      assert.equal(zone.body.hint.exact, undefined)
      assert.equal(zone.body.state.seeds.seeds, start - 3)

      const exact = await hint({ speciesId: 20, level: 'exacta' })
      if (start - 3 >= 4) {
        assert.equal(exact.status, 200)
        assert.equal(typeof exact.body.hint.exact.latitude, 'number')
        assert.equal(exact.body.state.seeds.seeds, start - 7)
      } else {
        assert.equal(exact.status, 409)
      }
      // Cazar sigue costando lo mismo: una planta ya cazada no admite pista.
      assert.equal((await hint({ speciesId: 999999, level: 'zona' })).status, 404)
    })

    await t.test('recoger una misión fácil da un sobre (una sola vez)', async () => {
      const user = await request('/auth/registro', { method: 'POST', body: { acceptTerms: true, name: 'Sobre', email: 'sobre@ejemplo.es', password: 'contraseña1' } })
      await request('/aventura/perfil', { method: 'PUT', cookie: user.cookie, body: { confirm: true, country: 'ES', birthDate: '2000-05-01' } })
      process.env.NM_PRUEBAS_AVENTURA = '1'
      try {
        await request('/aventura/pruebas', { method: 'POST', cookie: user.cookie, body: { action: 'ruta' } })
      } finally {
        delete process.env.NM_PRUEBAS_AVENTURA
      }
      const claimed = await request('/aventura/misiones/ruta-botanica/recoger', { method: 'POST', cookie: user.cookie })
      assert.equal(claimed.status, 200, JSON.stringify(claimed.body))
      assert.deepEqual(claimed.body.seeds, { unlocked: true, packs: 1, bags: 0, seeds: 0, perHunt: 5 })
      assert.equal((await request('/aventura/misiones/ruta-botanica/recoger', { method: 'POST', cookie: user.cookie })).status, 409)
      assert.equal((await request('/aventura/estado', { cookie: user.cookie })).body.seeds.packs, 1)
    })

    await t.test('rutas de descubrimiento: 5 plantas por ruta, progreso y un sobre al completarla', async () => {
      // Las rutas usan plantas con nombre científico real: se añaden al catálogo de pruebas.
      await pg.query(`insert into species (scientific_name, source) values ('Citrus aurantium','test'),('Phoenix dactylifera','test'),('Olea europaea','test'),('Punica granatum','test'),('Cercis siliquastrum','test')`)
      const ids = (await pg.query(`select id from species where scientific_name in ('Citrus aurantium','Phoenix dactylifera','Olea europaea','Punica granatum','Cercis siliquastrum') order by id`)).rows.map((r) => r.id)
      // Les damos más ejemplares que a las 120 de prueba para que entren en el catálogo.
      await pg.query(`insert into plant_locations (species_id, latitude, longitude, source, external_id, source_url)
        select s, 39.4699 + k * 0.0001, -0.3763, 'test', 'ruta-' || s || '-' || k, 'https://x' from unnest($1::int[]) s cross join generate_series(1, 200) k`, [ids])
      ;(await import('../src/services/adventureCaptures.ts')).resetCatalogCache()
      const user = await request('/auth/registro', { method: 'POST', body: { acceptTerms: true, name: 'Rutas', email: 'rutas@ejemplo.es', password: 'contraseña1' } })
      await request('/aventura/perfil', { method: 'PUT', cookie: user.cookie, body: { confirm: true, country: 'ES', birthDate: '2000-05-01' } })
      const list = await request('/aventura/rutas', { cookie: user.cookie })
      assert.equal(list.status, 200, JSON.stringify(list.body))
      assert.equal(list.body.routes.length, 5)
      const casco = list.body.routes.find((r) => r.id === 'casco-antiguo')
      assert.equal(casco.stops.length, 5)
      assert.deepEqual([casco.captured, casco.total, casco.completed], [0, 5, false])
      assert.ok(casco.stops.every((s) => s.latitude !== null))

      // Cazamos las 5 con energía y semillas: la última completa la ruta y da un sobre una sola vez.
      process.env.NM_PRUEBAS_AVENTURA = '1'
      try {
        const first = await request('/aventura/capturas', { method: 'POST', cookie: user.cookie, body: { speciesId: ids[0] } })
        assert.equal(first.body.status, 'registrada')
        // Cada planta de una ruta encontrada por primera vez regala una bolsita (sobre pequeño) de 3 semillas.
        assert.equal(first.body.seedsGifted, 3)
        assert.deepEqual([first.body.state.seeds.packs, first.body.state.seeds.unlocked], [1, true])
        for (const id of ids.slice(1, 4)) assert.equal((await request('/aventura/capturas', { method: 'POST', cookie: user.cookie, body: { speciesId: id } })).body.status, 'registrada')
        // Las bolsitas se acumulan sin abrir.
        assert.deepEqual((await request('/aventura/estado', { cookie: user.cookie })).body.seeds.packs, 4)
        const mid = await request('/aventura/rutas', { cookie: user.cookie })
        assert.equal(mid.body.routes.find((r) => r.id === 'casco-antiguo').captured, 4)
        // 5ª captura: se acabó la energía diaria (5 al día), pero la quinta aún cabe.
        const last = await request('/aventura/capturas', { method: 'POST', cookie: user.cookie, body: { speciesId: ids[4] } })
        assert.equal(last.body.status, 'registrada')
        assert.deepEqual(last.body.completedRoutes, ['casco-antiguo'])
        // 5 bolsitas + el sobre de la ruta completada; se abren por orden: 5 bolsitas de 3 y luego el sobre normal.
        assert.deepEqual([last.body.state.seeds.packs, last.body.state.seeds.bags], [6, 5])
        for (let i = 0; i < 5; i++) assert.equal((await request('/aventura/sobres/abrir', { method: 'POST', cookie: user.cookie })).body.seeds, 3)
        const route = await request('/aventura/sobres/abrir', { method: 'POST', cookie: user.cookie })
        assert.ok([5, 8].includes(route.body.seeds))
        assert.equal(route.body.state.seeds.packs, 0)
      } finally {
        delete process.env.NM_PRUEBAS_AVENTURA
      }
      const done = await request('/aventura/rutas', { cookie: user.cookie })
      assert.equal(done.body.routes.find((r) => r.id === 'casco-antiguo').completed, true)
      assert.equal((await request('/aventura/estado', { cookie: user.cookie })).body.seeds.packs, 0)
    })
  } finally {
    server?.close()
    await restore()
  }
})
