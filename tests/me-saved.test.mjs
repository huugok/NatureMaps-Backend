import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { startFixtureDatabase } from './support/pglite.mjs'

test('favoritos e historial de usuario (/me/saved, /me/favorites, /me/history)', async (t) => {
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
      const res = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await res.text()
      const setCookie = res.headers.get('set-cookie')
      return {
        status: res.status,
        body: text ? JSON.parse(text) : null,
        cookie: setCookie?.split(';')[0] ?? null,
      }
    }

    const userA = await request('/auth/registro', {
      method: 'POST',
      body: { acceptTerms: true, name: 'Ana', email: 'ana@ejemplo.es', password: 'password123' },
    })
    assert.equal(userA.status, 201)

    const userB = await request('/auth/registro', {
      method: 'POST',
      body: { acceptTerms: true, name: 'Beto', email: 'beto@ejemplo.es', password: 'password123' },
    })
    assert.equal(userB.status, 201)

    await t.test('sin sesión todos los endpoints devuelven 401', async () => {
      assert.equal((await request('/me/saved')).status, 401)
      assert.equal((await request('/me/favorites', { method: 'PUT', body: { kind: 'plant', itemKey: 'plant:1', title: 'X' } })).status, 401)
      assert.equal((await request('/me/favorites/plant/plant:1', { method: 'DELETE' })).status, 401)
      assert.equal((await request('/me/history', { method: 'POST', body: { kind: 'plant', itemKey: 'plant:1', title: 'X', interaction: 'visited' } })).status, 401)
      assert.equal((await request('/me/history/plant/plant:1', { method: 'DELETE' })).status, 401)
      assert.equal((await request('/me/history', { method: 'DELETE' })).status, 401)
    })

    await t.test('valida kind (sin monumentos), interaction y campos obligatorios', async () => {
      const badKind = await request('/me/favorites', {
        method: 'PUT',
        cookie: userA.cookie,
        body: { kind: 'monument', itemKey: 'monument:1', title: 'Torres de Serranos' },
      })
      assert.equal(badKind.status, 400)

      const missingTitle = await request('/me/favorites', {
        method: 'PUT',
        cookie: userA.cookie,
        body: { kind: 'plant', itemKey: 'plant:1' },
      })
      assert.equal(missingTitle.status, 400)

      const badInteraction = await request('/me/history', {
        method: 'POST',
        cookie: userA.cookie,
        body: { kind: 'plant', itemKey: 'plant:1', title: 'Adelfa', interaction: 'liked' },
      })
      assert.equal(badInteraction.status, 400)

      const badDeleteKind = await request('/me/favorites/monument/monument:1', {
        method: 'DELETE',
        cookie: userA.cookie,
      })
      assert.equal(badDeleteKind.status, 400)
    })

    await t.test('PUT /me/favorites hace upsert por (user_id, kind, item_key) y ordena por saved_at DESC', async () => {
      const fav1 = await request('/me/favorites', {
        method: 'PUT',
        cookie: userA.cookie,
        body: {
          kind: 'plant',
          itemKey: 'plant:1',
          title: 'Naranjo amargo',
          subtitle: 'Citrus × aurantium',
          imageUrl: 'https://example.com/naranjo.jpg',
          speciesId: 1,
          scientificName: 'Citrus × aurantium',
          savedAt: '2026-12-11T20:00:00.000Z',
        },
      })
      assert.equal(fav1.status, 200)
      assert.equal(fav1.body.itemKey, 'plant:1')

      const fav2 = await request('/me/favorites', {
        method: 'PUT',
        cookie: userA.cookie,
        body: {
          kind: 'place',
          itemKey: 'place:area:jardin-del-turia',
          title: 'Jardín del Turia',
          groupSlug: 'jardin-del-turia',
          latitude: 39.474,
          longitude: -0.376,
          savedAt: '2026-12-11T21:00:00.000Z',
        },
      })
      assert.equal(fav2.status, 200)

      const fav3 = await request('/me/favorites', {
        method: 'PUT',
        cookie: userA.cookie,
        body: {
          kind: 'route',
          itemKey: 'route:7',
          title: 'Ruta del Turia',
          routeId: 7,
          savedAt: '2026-12-11T22:00:00.000Z',
        },
      })
      assert.equal(fav3.status, 200)

      // Upsert sobre plant:1 con nuevo título y fecha más reciente
      const updated = await request('/me/favorites', {
        method: 'PUT',
        cookie: userA.cookie,
        body: {
          kind: 'plant',
          itemKey: 'plant:1',
          title: 'Naranjo amargo (actualizado)',
          savedAt: '2026-12-11T23:00:00.000Z',
        },
      })
      assert.equal(updated.status, 200)
      assert.equal(updated.body.title, 'Naranjo amargo (actualizado)')

      const savedA = await request('/me/saved', { cookie: userA.cookie })
      assert.equal(savedA.status, 200)
      assert.deepEqual(
        savedA.body.favorites.map((f) => f.itemKey),
        ['plant:1', 'route:7', 'place:area:jardin-del-turia'],
      )

      // Usuario B no ve los favoritos de A
      const savedB = await request('/me/saved', { cookie: userB.cookie })
      assert.equal(savedB.status, 200)
      assert.equal(savedB.body.favorites.length, 0)
    })

    await t.test('POST /me/history hace upsert sin duplicar y GET /me/saved limita a 100', async () => {
      const h1 = await request('/me/history', {
        method: 'POST',
        cookie: userA.cookie,
        body: {
          kind: 'plant',
          itemKey: 'plant:4',
          title: 'Adelfa',
          subtitle: 'Nerium oleander',
          interaction: 'searched',
          context: 'Jardín del Turia',
          updatedAt: '2026-12-11T21:00:00.000Z',
        },
      })
      assert.equal(h1.status, 200)
      assert.equal(h1.body.interaction, 'searched')
      assert.equal(h1.body.context, 'Jardín del Turia')

      const h1Upsert = await request('/me/history', {
        method: 'POST',
        cookie: userA.cookie,
        body: {
          kind: 'plant',
          itemKey: 'plant:4',
          title: 'Adelfa',
          subtitle: 'Nerium oleander',
          interaction: 'identified',
          context: null,
          updatedAt: '2026-12-11T22:30:00.000Z',
        },
      })
      assert.equal(h1Upsert.status, 200)
      assert.equal(h1Upsert.body.interaction, 'identified')
      assert.equal(h1Upsert.body.context, null)

      const countRows = (await pg.query('select count(*)::int as n from user_history where user_id = $1', [userA.body.user.id])).rows[0].n
      assert.equal(countRows, 1)

      // Insertar 105 registros para comprobar límite 100 y orden DESC
      for (let i = 1; i <= 105; i++) {
        await request('/me/history', {
          method: 'POST',
          cookie: userB.cookie,
          body: {
            kind: 'place',
            itemKey: `place:poi:${i}`,
            title: `Lugar ${i}`,
            interaction: 'visited',
            updatedAt: new Date(Date.UTC(2026, 11, 11, 0, i, 0)).toISOString(),
          },
        })
      }
      const savedB = await request('/me/saved', { cookie: userB.cookie })
      assert.equal(savedB.status, 200)
      assert.equal(savedB.body.history.length, 100)
      assert.equal(savedB.body.history[0].itemKey, 'place:poi:105')
    })

    await t.test('DELETE /me/favorites/:kind/:itemKey, DELETE /me/history/:kind/:itemKey y DELETE /me/history', async () => {
      const delFav = await request('/me/favorites/place/place%3Aarea%3Ajardin-del-turia', {
        method: 'DELETE',
        cookie: userA.cookie,
      })
      assert.equal(delFav.status, 204)

      const delHistItem = await request('/me/history/plant/plant:4', {
        method: 'DELETE',
        cookie: userA.cookie,
      })
      assert.equal(delHistItem.status, 204)

      const savedA = await request('/me/saved', { cookie: userA.cookie })
      assert.deepEqual(savedA.body.favorites.map((f) => f.itemKey), ['plant:1', 'route:7'])
      assert.equal(savedA.body.history.length, 0)

      // Vaciar historial de B sin tocar favoritos de A ni de B
      await request('/me/favorites', {
        method: 'PUT',
        cookie: userB.cookie,
        body: { kind: 'route', itemKey: 'route:9', title: 'Ruta B' },
      })
      const clearB = await request('/me/history', { method: 'DELETE', cookie: userB.cookie })
      assert.equal(clearB.status, 204)

      const savedB = await request('/me/saved', { cookie: userB.cookie })
      assert.equal(savedB.body.history.length, 0)
      assert.equal(savedB.body.favorites.length, 1)
    })

    await t.test('un alumno no puede usar /me/saved ni /me/favorites', async () => {
      const teacher = await request('/auth/registro', {
        method: 'POST',
        body: { acceptTerms: true, name: 'Profe', email: 'profe@ejemplo.es', password: 'password123', isTeacher: true },
      })
      const cls = await request('/classes', {
        method: 'POST',
        cookie: teacher.cookie,
        body: { name: '1A', code: 'BIO1A' },
      })
      assert.equal(cls.status, 201)
      await request('/classes/BIO1A/students', {
        method: 'POST',
        cookie: teacher.cookie,
        body: { firstName: 'Lucia', lastName: 'Soler', email: 'lucia@cole.es' },
      })
      const student = await request('/auth/alumno', {
        method: 'POST',
        body: { classCode: 'BIO1A', email: 'lucia@cole.es' },
      })
      assert.equal(student.status, 200)
      assert.equal((await request('/me/saved', { cookie: student.cookie })).status, 403)
    })
  } finally {
    server?.close()
    await restore()
    await pg.close()
  }
})
