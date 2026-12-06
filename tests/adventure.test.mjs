import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { startFixtureDatabase } from './support/pglite.mjs'

// Modo aventura: perfil de jugador, eventos con XP, logros, misiones y premios.
// Con la caza de especies (NM-29): catálogo de 120, energía diaria y capturas.

test('modo aventura', async (t) => {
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

    const registered = await request('/auth/registro', { method: 'POST', body: { acceptTerms: true, name: 'Lucía', email: 'lucia@ejemplo.es', password: 'contraseña1' } })
    const cookie = registered.cookie
    const userId = registered.body.user.id

    await pg.query(`insert into editorial_articles (slug, language, topic, title, summary, body, sources)
      values ${['jardin-del-turia', 'albufera', 'huerta', 'barraca', 'palmeras'].map((slug) => `('${slug}', 'es', 'flora', 'T', 'R', 'C', '[{"name":"x"}]')`).join(', ')}`)
    await pg.query(`insert into green_areas (source, external_id, name, reported_name, group_slug, geometry, min_latitude, max_latitude, min_longitude, max_longitude, latitude, longitude, source_url)
      values ${['jardin-del-turia', 'viveros'].map((g, i) => `('t', '${i}', '${g}', '${g}', '${g}', '{}', 39, 39.1, -0.4, -0.3, 39.05, -0.35, 'https://x')`).join(', ')}`)

    await t.test('pide sesión y no deja entrar a los alumnos', async () => {
      assert.equal((await request('/aventura/estado')).status, 401)
    })

    await t.test('sin perfil devuelve el estado vacío con la caza activa', async () => {
      const res = await request('/aventura/estado', { cookie })
      assert.equal(res.status, 200)
      assert.equal(res.body.profile, null)
      assert.equal(res.body.level, 1)
      assert.equal(res.body.xp, 0)
      assert.equal(res.body.capturesEnabled, true)
      assert.equal(res.body.achievements.length, 13)
      assert.ok(!res.body.achievements.find((a) => a.id === 'cazador').pending)
      assert.ok(!res.body.achievements.find((a) => a.id === 'explorador').pending)
      assert.equal(res.body.missions.length, 11)
      assert.ok(!res.body.missions.find((m) => m.id === 'caza-5').pending)
      assert.equal(res.body.rewards.length, 14)
      assert.ok(res.body.rewards.every((r) => !r.unlocked))
    })

    await t.test('los eventos exigen haber completado los datos', async () => {
      const res = await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'mode_opened' } })
      assert.equal(res.status, 409)
    })

    await t.test('guarda los datos solo con confirmación y validados', async () => {
      assert.equal((await request('/aventura/perfil', { method: 'PUT', cookie, body: { country: 'ES', birthDate: '2000-05-01' } })).status, 400)
      assert.equal((await request('/aventura/perfil', { method: 'PUT', cookie, body: { confirm: true, country: 'España', birthDate: '2000-05-01' } })).status, 400)
      assert.equal((await request('/aventura/perfil', { method: 'PUT', cookie, body: { confirm: true, country: 'ES', birthDate: '2000-02-30' } })).status, 400)
      assert.equal((await request('/aventura/perfil', { method: 'PUT', cookie, body: { confirm: true, country: 'ES', birthDate: '2999-01-01' } })).status, 400)
      assert.equal((await request('/aventura/perfil', { method: 'PUT', cookie, body: { confirm: true, country: 'ES', birthDate: '2000-05-01', titleForm: 'otro' } })).status, 400)
      const res = await request('/aventura/perfil', { method: 'PUT', cookie, body: { confirm: true, country: 'es', birthDate: '2000-05-01', titleForm: 'ella' } })
      assert.equal(res.status, 200)
      assert.deepEqual(res.body.profile, {
        country: 'ES', birthDate: '2000-05-01', titleForm: 'ella', guideSeen: false,
        applied: { title: null, frame: null, background: null, melody: null },
      })
    })

    await t.test('cambia la forma de los títulos y marca la guía como vista', async () => {
      const res = await request('/aventura/perfil', { method: 'PATCH', cookie, body: { titleForm: 'neutro', guideSeen: true } })
      assert.equal(res.status, 200)
      assert.equal(res.body.profile.titleForm, 'neutro')
      assert.equal(res.body.profile.guideSeen, true)
      assert.equal((await request('/aventura/perfil', { method: 'PATCH', cookie, body: {} })).status, 400)
    })

    await t.test('abrir el modo cuenta una vez al día y completa la misión diaria', async () => {
      const first = await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'mode_opened' } })
      assert.equal(first.body.recorded, true)
      const again = await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'mode_opened' } })
      assert.equal(again.body.recorded, false)
      const mission = again.body.state.missions.find((m) => m.id === 'abre-aventura')
      assert.deepEqual([mission.progress, mission.completed, mission.claimed], [1, true, false])
    })

    await t.test('recoge una misión completada una sola vez y suma su XP', async () => {
      assert.equal((await request('/aventura/misiones/ruta-botanica/recoger', { method: 'POST', cookie })).status, 409)
      assert.equal((await request('/aventura/misiones/no-existe/recoger', { method: 'POST', cookie })).status, 404)
      assert.equal((await request('/aventura/misiones/caza-5/recoger', { method: 'POST', cookie })).status, 409)
      const res = await request('/aventura/misiones/abre-aventura/recoger', { method: 'POST', cookie })
      assert.equal(res.status, 200)
      assert.equal(res.body.xp, 10)
      assert.ok(res.body.missions.find((m) => m.id === 'abre-aventura').claimed)
      assert.equal((await request('/aventura/misiones/abre-aventura/recoger', { method: 'POST', cookie })).status, 409)
    })

    await t.test('leer artículos da XP una vez por artículo y desbloquea Lectora curiosa', async () => {
      assert.equal((await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'article_read', ref: 'no-existe' } })).status, 404)
      assert.equal((await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'article_read', ref: 'Mal Slug' } })).status, 400)
      let last
      for (const ref of ['jardin-del-turia', 'albufera', 'huerta', 'barraca', 'palmeras']) {
        last = await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'article_read', ref } })
        assert.equal(last.body.xp, 10)
      }
      assert.deepEqual(last.body.newAchievements, ['lectora-curiosa'])
      const repeated = await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'article_read', ref: 'albufera' } })
      assert.equal(repeated.body.recorded, false)
      assert.ok(repeated.body.state.rewards.find((r) => r.id === 'sabia-de-valencia').unlocked)
    })

    await t.test('aplica solo premios conseguidos y del tipo correcto, y los quita', async () => {
      assert.equal((await request('/aventura/premios/title', { method: 'PUT', cookie, body: { reward: 'exploradora-del-turia' } })).status, 403)
      assert.equal((await request('/aventura/premios/frame', { method: 'PUT', cookie, body: { reward: 'sabia-de-valencia' } })).status, 400)
      assert.equal((await request('/aventura/premios/sombrero', { method: 'PUT', cookie, body: { reward: null } })).status, 404)
      const applied = await request('/aventura/premios/title', { method: 'PUT', cookie, body: { reward: 'sabia-de-valencia' } })
      assert.equal(applied.body.profile.applied.title, 'sabia-de-valencia')
      const removed = await request('/aventura/premios/title', { method: 'PUT', cookie, body: { reward: null } })
      assert.equal(removed.body.profile.applied.title, null)
    })

    await t.test('una ruta rápida desbloquea Súperveloz y valida los datos', async () => {
      assert.equal((await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'route_completed', meters: 0, minutes: 10 } })).status, 400)
      assert.equal((await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'route_completed', meters: 2500 } })).status, 400)
      const res = await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'route_completed', meters: 2500, minutes: 18 } })
      assert.equal(res.status, 200, JSON.stringify(res.body))
      assert.equal(res.body.xp, 40)
      assert.ok(res.body.newAchievements.includes('superveloz'))
      assert.ok(res.body.state.missions.find((m) => m.id === 'ruta-botanica').completed)
      const semilla = res.body.state.achievements.find((a) => a.id === 'semilla')
      assert.deepEqual([semilla.category, semilla.progress, semilla.goal, semilla.unlocked], ['distancia', 2, 5, false])
      assert.deepEqual(res.body.state.achievements.filter((a) => a.category === 'distancia').map((a) => a.goal), [5, 10, 50, 100, 500])
    })

    await t.test('una zona verde cuenta una vez al día', async () => {
      const first = await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'green_area_visited', ref: 'viveros' } })
      assert.equal(first.body.recorded, true)
      const again = await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'green_area_visited', ref: 'viveros' } })
      assert.equal(again.body.recorded, false)
      assert.equal((await request('/aventura/eventos', { method: 'POST', cookie, body: { kind: 'capture', ref: 'x' } })).status, 400)
    })

    await t.test('siete días seguidos dan la racha', async () => {
      const values = Array.from({ length: 7 }, (_, i) => `(${userId}, 'mode_opened', 0, date '2026-01-01' + ${i})`).join(', ')
      await pg.query(`insert into adventure_events (user_id, kind, xp, day) values ${values}`)
      const res = await request('/aventura/estado', { cookie })
      const streak = res.body.achievements.find((a) => a.id === 'racha')
      assert.deepEqual([streak.progress, streak.unlocked], [7, true])
    })

    await t.test('los alumnos no tienen modo aventura', async () => {
      const teacher = await request('/auth/registro', { method: 'POST', body: { acceptTerms: true, name: 'Profe', email: 'profe@ejemplo.es', password: 'contraseña2', isTeacher: true } })
      const created = await request('/classes', { method: 'POST', cookie: teacher.cookie, body: { name: '4ºB' } })
      const classCode = created.body.code
      await request(`/classes/${classCode}/students`, { method: 'POST', cookie: teacher.cookie, body: { firstName: 'Alu', lastName: 'Mno', email: 'alu@ejemplo.es' } })
      const student = await request('/auth/alumno', { method: 'POST', body: { classCode, email: 'alu@ejemplo.es' } })
      assert.equal(student.status, 200)
      assert.equal((await request('/aventura/estado', { cookie: student.cookie })).status, 403)
    })

    await t.test('las herramientas de prueba solo existen en el backend local', async () => {
      assert.equal((await request('/aventura/estado', { cookie })).body.testTools, false)
      assert.equal((await request('/aventura/pruebas', { method: 'POST', cookie, body: { action: 'ruta' } })).status, 404)

      process.env.NM_PRUEBAS_AVENTURA = '1'
      try {
        assert.equal((await request('/aventura/estado', { cookie })).body.testTools, true)
        assert.equal((await request('/aventura/pruebas', { method: 'POST', cookie, body: { action: 'otra' } })).status, 400)
        const early = await request('/aventura/pruebas', { method: 'POST', cookie, body: { action: 'ruta-madrugada' } })
        assert.equal(early.status, 200, JSON.stringify(early.body))
        // Entre las 0:00 y las 8:00 de València cualquier ruta anterior ya cuenta como madrugadora.
        assert.ok(early.body.state.achievements.find((a) => a.id === 'madrugador').unlocked, JSON.stringify(early.body.newAchievements))

        const all = await request('/aventura/pruebas', { method: 'POST', cookie, body: { action: 'todo' } })
        const locked = all.body.state.achievements.filter((a) => !a.pending && !a.unlocked).map((a) => a.id)
        assert.deepEqual(locked, [])
        assert.ok(all.body.newAchievements.includes('secuoya'), JSON.stringify(all.body.newAchievements))
        assert.ok(all.body.state.level >= 5, String(all.body.state.level))

        const reset = await request('/aventura/pruebas', { method: 'POST', cookie, body: { action: 'reiniciar' } })
        // Los datos de la jugadora se conservan (también cómo se la nombra); solo se borra el progreso.
        assert.ok(reset.body.state.profile, JSON.stringify(reset.body.state))
        assert.equal(reset.body.state.profile.guideSeen, false)
        assert.equal(reset.body.state.xp, 0)
      } finally {
        delete process.env.NM_PRUEBAS_AVENTURA
      }
    })

    await t.test('la jugadora de demostración llega con progreso a medias', async () => {
      const { seedDemoPlayer, DEMO_PLAYER } = await import('../src/services/adventureTestTools.ts')
      const summary = await seedDemoPlayer()
      assert.match(summary, /nivel 3/)
      const login = await request('/auth/login', { method: 'POST', body: { email: DEMO_PLAYER.email, password: DEMO_PLAYER.password } })
      const state = (await request('/aventura/estado', { cookie: login.cookie })).body
      const unlocked = state.achievements.filter((a) => a.unlocked).map((a) => a.id)
      assert.deepEqual(unlocked.sort(), ['plantula', 'semilla'])
      assert.equal(state.profile.guideSeen, false)
      // Al abrir el modo hoy completa la racha de 7 días.
      const opened = await request('/aventura/eventos', { method: 'POST', cookie: login.cookie, body: { kind: 'mode_opened' } })
      assert.ok(opened.body.newAchievements.includes('racha'), JSON.stringify(opened.body))
    })
  } finally {
    server?.close()
    await restore()
  }
})
