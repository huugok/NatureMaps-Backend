import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { startFixtureDatabase } from './support/pglite.mjs'

// Creación manual de rutas (POST /routes), propiedad real (user_id + is_admin),
// privacidad en listado/detalle y cascada al borrar usuario. Valhalla simulado.

const PALAU = { kind: 'poi', id: 223, name: 'Palau de la Música', latitude: 39.4661, longitude: -0.3605, speciesId: null }
const NARANJO = { kind: 'planta', id: 101, name: 'Naranjo amargo', latitude: 39.4685, longitude: -0.3642, speciesId: 12 }
const JACARANDA = { kind: 'planta', id: 102, name: 'Jacaranda', latitude: 39.4702, longitude: -0.3698, speciesId: 15 }

function stopAt(n) {
  return { kind: 'planta', id: n, name: `Parada ${n}`, latitude: 39.4 + n / 1000, longitude: -0.37, speciesId: null }
}

test('POST /routes: creación, propiedad, privacidad, validaciones y errores', async (t) => {
  const { pg, restore } = await startFixtureDatabase()
  try {
    process.env.VALHALLA_URL = 'https://valhalla.test'
    const originalFetch = globalThis.fetch
    let valhallaStatus = 200
    let valhallaCalls = 0
    let valhallaLocations = []
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.hostname === '127.0.0.1') return originalFetch(input, init)
      valhallaCalls++
      const body = JSON.parse(init.body)
      valhallaLocations.push(body.locations)
      if (valhallaStatus !== 200) return new Response('error', { status: valhallaStatus })
      return Response.json({
        trip: {
          status: 0,
          summary: { length: 0.45, time: 320 },
          legs: [{ shape: '_a~iF~}~f@_ibE~hbE', summary: { length: 0.45, time: 320 } }],
        },
      })
    }

    const { app } = await import('../src/app.ts')
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const root = `http://127.0.0.1:${server.address().port}`
    t.after(() => new Promise((resolve) => server.close(resolve)))

    async function api(path, { method = 'GET', body, cookie } = {}) {
      const headers = {}
      if (body !== undefined) headers['content-type'] = 'application/json'
      if (cookie) headers.cookie = cookie
      const res = await originalFetch(`${root}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await res.text()
      const setCookie = res.headers.get('set-cookie')
      return {
        status: res.status,
        headers: res.headers,
        body: text ? JSON.parse(text) : null,
        cookie: setCookie?.split(';')[0] ?? null,
      }
    }

    async function register(payload) {
      const res = await api('/auth/registro', { method: 'POST', body: { acceptTerms: true, ...payload } })
      assert.equal(res.status, 201)
      return { user: res.body.user, cookie: res.cookie }
    }

    const teacher = await register({
      name: 'Profe Demo',
      email: 'profesor.test@edu.gva.es',
      password: 'Docente2026!',
      isTeacher: true,
    })
    assert.equal(teacher.user.id, 2, 'usuario sistema ocupa id=1; el primer registro recibe id=2')
    assert.equal(teacher.user.role, 'profesor')
    assert.equal(teacher.user.isAdmin, false)

    const owner = await register({ name: 'Dueño', email: 'dueno@ejemplo.es', password: 'contraseña1' })
    const other = await register({ name: 'Otro', email: 'otro@ejemplo.es', password: 'contraseña2' })
    const admin = await register({ name: 'Admin', email: 'admin@ejemplo.es', password: 'contraseña3' })
    await pg.query('update users set is_admin = true where id = $1', [admin.user.id])

    const cls = await api('/classes', { method: 'POST', cookie: teacher.cookie, body: { name: 'Botánica', code: 'BOT01' } })
    assert.equal(cls.status, 201)
    const addStu = await api('/classes/BOT01/students', {
      method: 'POST',
      cookie: teacher.cookie,
      body: { firstName: 'Alumna', lastName: 'Demo', email: 'alumna@naturemaps.test' },
    })
    assert.equal(addStu.status, 201)
    const student = await api('/auth/alumno', {
      method: 'POST',
      body: { classCode: 'BOT01', email: 'alumna@naturemaps.test' },
    })
    assert.equal(student.status, 200)
    assert.equal(student.body.user.kind, 'student')

    const catRow = await pg.query(`
      insert into routes (name, theme, shape, length_category, distance_meters, duration_seconds,
        start_latitude, start_longitude, description, stops, path, origen, user_id)
      values ('Ruta Catálogo', 'botanica', 'circular', 'corta', 1200, 900, 39.47, -0.37, 'Catálogo oficial',
        $1::jsonb, $2::jsonb, 'Predeterminado', 1)
      returning id
    `, [JSON.stringify([PALAU, NARANJO]), JSON.stringify([{ latitude: 39.47, longitude: -0.37 }, { latitude: 39.46, longitude: -0.36 }])])
    const catalogId = catRow.rows[0].id

    const valid = {
      name: 'Paseo del Turia',
      theme: 'mixta',
      description: 'De la música a los árboles',
      stops: [PALAU, NARANJO, JACARANDA],
    }

    await t.test('401 sin sesión y 403 para alumnos', async () => {
      assert.equal((await api('/routes', { method: 'POST', body: valid })).status, 401)
      assert.equal((await api('/routes', { method: 'POST', cookie: student.cookie, body: valid })).status, 403)
    })

    await t.test('400 validaciones: campos, <2, parada inválida, >25 y consecutivas duplicadas', async () => {
      const badPayloads = [
        { ...valid, name: '   ' },
        { ...valid, theme: 'invalido' },
        { ...valid, shape: 'invalida' },
        { ...valid, shape: 123 },
        { ...valid, description: '' },
        { ...valid, stops: [PALAU] },
        { ...valid, stops: [PALAU, { ...NARANJO, latitude: 120 }] },
        { ...valid, stops: Array.from({ length: 26 }, (_, i) => stopAt(i + 1)) },
        { ...valid, stops: [PALAU, { ...NARANJO, latitude: PALAU.latitude, longitude: PALAU.longitude }, JACARANDA] },
      ]
      for (const payload of badPayloads) {
        const res = await api('/routes', { method: 'POST', cookie: owner.cookie, body: payload })
        assert.equal(res.status, 400)
      }
    })

    let ownerRouteId
    await t.test('201 crea ruta lineal con orden exacto, Location y Valhalla sin cerrar anillo', async () => {
      valhallaCalls = 0
      valhallaLocations = []
      const res = await api('/routes', { method: 'POST', cookie: owner.cookie, body: valid })
      assert.equal(res.status, 201)
      ownerRouteId = res.body.id
      assert.equal(res.headers.get('location'), `/routes/${ownerRouteId}`)
      assert.equal(res.body.origin, 'Usuario')
      assert.equal(res.body.userId, owner.user.id)
      assert.equal(res.body.shape, 'lineal')
      assert.deepEqual(res.body.start, { latitude: PALAU.latitude, longitude: PALAU.longitude })
      assert.deepEqual(res.body.stops, [PALAU, NARANJO, JACARANDA])
      assert.equal(res.body.stops[res.body.stops.length - 1].id, JACARANDA.id)
      assert.ok(res.body.distanceMeters > 0)
      assert.ok(res.body.durationSeconds > 0)
      assert.equal(res.body.lengthCategory, 'corta')
      assert.ok(Array.isArray(res.body.path) && res.body.path.length >= 2)

      assert.equal(valhallaCalls, 2, '3 paradas lineales = 2 tramos sin cerrar anillo')
      assert.deepEqual(valhallaLocations, [
        [{ lat: PALAU.latitude, lon: PALAU.longitude }, { lat: NARANJO.latitude, lon: NARANJO.longitude }],
        [{ lat: NARANJO.latitude, lon: NARANJO.longitude }, { lat: JACARANDA.latitude, lon: JACARANDA.longitude }],
      ])
    })

    let teacherRouteId
    await t.test('201 el profesor demo (isTeacher, no admin) crea con user_id=2 y accede a su ruta', async () => {
      const res = await api('/routes', {
        method: 'POST',
        cookie: teacher.cookie,
        body: { ...valid, name: 'Ruta de clase' },
      })
      assert.equal(res.status, 201)
      teacherRouteId = res.body.id
      assert.equal(res.body.userId, 2)
      assert.equal(res.body.origin, 'Usuario')

      const detail = await api(`/routes/${teacherRouteId}`, { cookie: teacher.cookie })
      assert.equal(detail.status, 200)
      assert.equal(detail.body.name, 'Ruta de clase')
    })

    await t.test('privacidad en GET /routes y GET /routes/:id', async () => {
      const anonList = await api('/routes')
      assert.deepEqual(anonList.body.routes.map((r) => r.id), [catalogId])
      assert.equal((await api(`/routes/${ownerRouteId}`)).status, 404)

      const studentList = await api('/routes', { cookie: student.cookie })
      assert.deepEqual(studentList.body.routes.map((r) => r.id), [catalogId])
      assert.equal((await api(`/routes/${ownerRouteId}`, { cookie: student.cookie })).status, 404)

      const otherList = await api('/routes', { cookie: other.cookie })
      assert.deepEqual(otherList.body.routes.map((r) => r.id), [catalogId])
      assert.equal((await api(`/routes/${ownerRouteId}`, { cookie: other.cookie })).status, 404)

      const ownerList = await api('/routes', { cookie: owner.cookie })
      assert.deepEqual(new Set(ownerList.body.routes.map((r) => r.id)), new Set([catalogId, ownerRouteId]))
      assert.equal((await api(`/routes/${ownerRouteId}`, { cookie: owner.cookie })).status, 200)
      assert.equal((await api(`/routes/${teacherRouteId}`, { cookie: owner.cookie })).status, 404)

      const adminList = await api('/routes', { cookie: admin.cookie })
      assert.deepEqual(new Set(adminList.body.routes.map((r) => r.id)), new Set([catalogId, ownerRouteId, teacherRouteId]))
      assert.equal((await api(`/routes/${ownerRouteId}`, { cookie: admin.cookie })).status, 200)
    })

    await t.test('409 nombre duplicado sin llamar a Valhalla', async () => {
      const callsBefore = valhallaCalls
      const dup = await api('/routes', { method: 'POST', cookie: owner.cookie, body: valid })
      assert.equal(dup.status, 409)
      assert.equal(valhallaCalls, callsBefore)
    })

    await t.test('propiedad PUT/DELETE: otro 403, dueño 200/204, admin 200/204 y catálogo', async () => {
      const editBody = { ...valid, name: 'Paseo editado', description: 'Actualizada' }
      assert.equal((await api(`/routes/${ownerRouteId}`, { method: 'PUT', cookie: other.cookie, body: editBody })).status, 403)
      assert.equal((await api(`/routes/${ownerRouteId}`, { method: 'DELETE', cookie: other.cookie })).status, 403)

      const ownerPut = await api(`/routes/${ownerRouteId}`, { method: 'PUT', cookie: owner.cookie, body: editBody })
      assert.equal(ownerPut.status, 200)
      assert.equal(ownerPut.body.name, 'Paseo editado')

      assert.equal((await api(`/routes/${catalogId}`, { method: 'PUT', cookie: owner.cookie, body: { ...editBody, name: 'Hack' } })).status, 403)
      assert.equal((await api(`/routes/${catalogId}`, { method: 'DELETE', cookie: owner.cookie })).status, 403)
      const adminCatPut = await api(`/routes/${catalogId}`, {
        method: 'PUT',
        cookie: admin.cookie,
        body: { ...editBody, name: 'Catálogo editado' },
      })
      assert.equal(adminCatPut.status, 200)
      assert.equal((await api(`/routes/${catalogId}`, { method: 'DELETE', cookie: admin.cookie })).status, 204)

      const adminPut = await api(`/routes/${ownerRouteId}`, {
        method: 'PUT',
        cookie: admin.cookie,
        body: { ...editBody, name: 'Editada por admin' },
      })
      assert.equal(adminPut.status, 200)

      assert.equal((await api(`/routes/${ownerRouteId}`, { method: 'DELETE', cookie: admin.cookie })).status, 204)
      assert.equal((await api(`/routes/${teacherRouteId}`, { method: 'DELETE', cookie: teacher.cookie })).status, 204)
    })

    await t.test('201 crea ruta circular cerrando el anillo en Valhalla cuando shape=circular', async () => {
      valhallaCalls = 0
      valhallaLocations = []
      const res = await api('/routes', {
        method: 'POST',
        cookie: owner.cookie,
        body: { ...valid, name: 'Anillo del Turia', shape: 'circular' },
      })
      assert.equal(res.status, 201)
      assert.equal(res.body.shape, 'circular')
      assert.deepEqual(res.body.stops, [PALAU, NARANJO, JACARANDA])
      assert.equal(valhallaCalls, 3, '3 paradas circulares = 3 tramos cerrando anillo (4 waypoints)')
      assert.deepEqual(valhallaLocations, [
        [{ lat: PALAU.latitude, lon: PALAU.longitude }, { lat: NARANJO.latitude, lon: NARANJO.longitude }],
        [{ lat: NARANJO.latitude, lon: NARANJO.longitude }, { lat: JACARANDA.latitude, lon: JACARANDA.longitude }],
        [{ lat: JACARANDA.latitude, lon: JACARANDA.longitude }, { lat: PALAU.latitude, lon: PALAU.longitude }],
      ])

      const detail = await api(`/routes/${res.body.id}`, { cookie: owner.cookie })
      assert.equal(detail.status, 200)
      assert.equal(detail.body.shape, 'circular')
      assert.equal((await api(`/routes/${res.body.id}`, { method: 'DELETE', cookie: owner.cookie })).status, 204)
    })

    await t.test('502 cuando Valhalla falla (sin guardar fila)', async () => {
      valhallaStatus = 500
      const res = await api('/routes', {
        method: 'POST',
        cookie: owner.cookie,
        body: { ...valid, name: 'Ruta fallida' },
      })
      valhallaStatus = 200
      assert.equal(res.status, 502)
      assert.equal((await pg.query("select count(*)::int n from routes where name = 'Ruta fallida'")).rows[0].n, 0)
    })

    await t.test('ON DELETE cascade: borrar un usuario elimina sus rutas', async () => {
      const created = await api('/routes', {
        method: 'POST',
        cookie: owner.cookie,
        body: { ...valid, name: 'Para cascada' },
      })
      assert.equal(created.status, 201)
      await pg.query('delete from users where id = $1', [owner.user.id])
      assert.equal((await pg.query('select count(*)::int n from routes where id = $1', [created.body.id])).rows[0].n, 0)
    })

    await t.test('429 rate limit al superar el umbral por minuto', async () => {
      let status = 201
      for (let i = 0; i < 20; i++) {
        const res = await api('/routes', {
          method: 'POST',
          cookie: other.cookie,
          body: { ...valid, name: `Spam ${i}` },
        })
        status = res.status
        if (status === 429) break
      }
      assert.equal(status, 429)
    })
  } finally { await restore(); await pg.close() }
})
