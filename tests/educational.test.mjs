import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { startFixtureDatabase } from './support/pglite.mjs'

// Modo Educativo (NM-31): autenticación institucional (@edu.gva.es), gestión de
// sesiones de clase, selección y cambio de rutas sin romper histórico, creación
// de cuestionarios, acceso/entrega del alumno y resultados de clase (PA 4254–4257).

test('modo educativo: panel del profesor, rutas, tests y resultados (PA 4254-4257)', async (t) => {
  const { pg, restore } = await startFixtureDatabase()
  let server
  try {
    const { seedDemoClass } = await import('../src/db/seedDemoClass.ts')
    await seedDemoClass()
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

    let teacherCookie
    let studentCookie
    let turiaRouteId

    await t.test('PA 4254: login y registro docente con @edu.gva.es funciona y rechaza correos personales', async () => {
      const registerDenied = await request('/auth/registro', {
        method: 'POST',
        body: { acceptTerms: true, name: 'Profe Personal', email: 'profesor@gmail.com', password: 'Docente2026!', isTeacher: true },
      })
      assert.equal(registerDenied.status, 403)
      assert.equal(registerDenied.body.code, 'INSTITUTIONAL_EMAIL_REQUIRED')
      assert.match(registerDenied.body.error, /@edu\.gva\.es/i)

      const personalDenied = await request('/auth/login', {
        method: 'POST',
        body: { email: 'profesor@gmail.com', password: 'Docente2026!', scope: 'academico' },
      })
      assert.equal(personalDenied.status, 403)
      assert.equal(personalDenied.body.code, 'INSTITUTIONAL_EMAIL_REQUIRED')
      assert.match(personalDenied.body.error, /@edu\.gva\.es/i)

      // Si el docente intenta entrar por el login de alumnos, recibe sugerencia de redirección.
      const teacherInStudentLogin = await request('/auth/alumno', {
        method: 'POST',
        body: { classCode: 'VLC2026', email: 'profesor.test@edu.gva.es' },
      })
      assert.equal(teacherInStudentLogin.status, 403)
      assert.equal(teacherInStudentLogin.body.code, 'TEACHER_REDIRECT')

      const ok = await request('/auth/login', {
        method: 'POST',
        body: { email: 'profesor.test@edu.gva.es', password: 'Docente2026!', scope: 'academico' },
      })
      assert.equal(ok.status, 200)
      assert.equal(ok.body.user.role, 'profesor')
      assert.equal(ok.body.user.email, 'profesor.test@edu.gva.es')
      teacherCookie = ok.cookie
    })

    await t.test('PA 4255: sesión activa, selección de Ruta botánica Jardín del Turia y cambio sin romper histórico', async () => {
      const list = await request('/classes', { cookie: teacherCookie })
      assert.equal(list.status, 200)
      assert.equal(list.body.length, 1)
      const session = list.body[0]
      assert.equal(session.code, 'VLC2026')
      assert.equal(session.name, '4ºB - IES Lluís Vives')
      assert.equal(session.students, 5)
      assert.equal(session.activeRoute.name, 'Jardín de las Hespérides')

      const routesRes = await request('/routes')
      assert.equal(routesRes.status, 200)
      const catalog = Array.isArray(routesRes.body) ? routesRes.body : routesRes.body.routes
      const turia = catalog.find((r) => r.name === 'Ruta botánica Jardín del Turia')
      assert.ok(turia, 'Debe existir la Ruta botánica Jardín del Turia en el catálogo')
      assert.equal(turia.distanceMeters, 3200)
      assert.equal(turia.stopsCount, 8)
      turiaRouteId = turia.id

      const assigned = await request('/classes/VLC2026', {
        method: 'PATCH',
        cookie: teacherCookie,
        body: {
          activeRouteId: turiaRouteId,
          pedagogicalNotes: 'Biología 4º ESO — Flora del cauce del Turia',
        },
      })
      assert.equal(assigned.status, 200)
      assert.equal(assigned.body.activeRoute.id, turiaRouteId)
      assert.equal(assigned.body.activeRoute.stopsCount, 8)
      assert.equal(assigned.body.pedagogicalNotes, 'Biología 4º ESO — Flora del cauce del Turia')

      // Quitar la ruta asignada no borra ni el cuestionario ni los resultados históricos.
      const unassigned = await request('/classes/VLC2026', {
        method: 'PATCH',
        cookie: teacherCookie,
        body: { activeRouteId: null },
      })
      assert.equal(unassigned.status, 200)
      assert.equal(unassigned.body.activeRoute, null)
      assert.ok(unassigned.body.activeQuiz, 'El cuestionario sigue vinculado al histórico')

      const resultsWhileUnassigned = await request('/classes/VLC2026/results', { cookie: teacherCookie })
      assert.equal(resultsWhileUnassigned.status, 200)
      assert.equal(resultsWhileUnassigned.body.summary.submittedCount, 3)

      // Volver a asignar Ruta botánica Jardín del Turia para continuar con PA 4256.
      const reassigned = await request('/classes/VLC2026', {
        method: 'PATCH',
        cookie: teacherCookie,
        body: { activeRouteId: turiaRouteId },
      })
      assert.equal(reassigned.status, 200)
      assert.equal(reassigned.body.activeRoute.name, 'Ruta botánica Jardín del Turia')
    })

    await t.test('PA 4256: crear/asignar cuestionario y permitir al alumno verlo y responderlo', async () => {
      const saved = await request('/classes/VLC2026/quiz', {
        method: 'PUT',
        cookie: teacherCookie,
        body: {
          title: 'Cuestionario de 4ºB - Ruta del Turia',
          minCorrectAnswers: 3,
          replace: true,
          questions: [
            {
              type: 'multiple_choice',
              prompt: '¿Cuál es el nombre científico del naranjo amargo?',
              options: ['Citrus × aurantium', 'Ficus macrophylla', 'Olea europaea', 'Pinus halepensis'],
              correctOptionIndex: 0,
            },
            {
              type: 'multiple_choice',
              prompt: '¿Qué árbol del Turia es conocido como palo borracho?',
              options: ['Jacaranda mimosifolia', 'Chorisia speciosa', 'Ceratonia siliqua', 'Laurus nobilis'],
              correctOptionIndex: 1,
            },
            {
              type: 'true_false',
              prompt: 'El pino carrasco (Pinus halepensis) es típico del bosque mediterráneo.',
              options: ['Verdadero', 'Falso'],
              correctOptionIndex: 0,
            },
            {
              type: 'multiple_choice',
              prompt: '¿Qué especie del recorrido produce algarrobas?',
              options: ['Ceratonia siliqua', 'Phoenix canariensis', 'Olea europaea', 'Ficus macrophylla'],
              correctOptionIndex: 0,
            },
            {
              type: 'multiple_choice',
              prompt: '¿Cuál de estas especies es una palmera?',
              options: ['Olea europaea', 'Phoenix canariensis', 'Pinus halepensis', 'Citrus × aurantium'],
              correctOptionIndex: 1,
            },
          ],
        },
      })
      assert.equal(saved.status, 200)
      assert.equal(saved.body.title, 'Cuestionario de 4ºB - Ruta del Turia')
      assert.equal(saved.body.questionCount, 5)
      assert.equal(saved.body.minCorrectAnswers, 3)

      // El alumno entra en la sesión y ve la ruta asignada y el cuestionario sin revelar soluciones.
      const studentAuth = await request('/auth/alumno', {
        method: 'POST',
        body: { classCode: 'VLC2026', email: 'lucia@alumnos.es' },
      })
      assert.equal(studentAuth.status, 200)
      studentCookie = studentAuth.cookie

      const studentSession = await request('/student/session', { cookie: studentCookie })
      assert.equal(studentSession.status, 200)
      assert.equal(studentSession.body.activeRoute.name, 'Ruta botánica Jardín del Turia')
      assert.equal(studentSession.body.quiz.title, 'Cuestionario de 4ºB - Ruta del Turia')
      assert.equal(studentSession.body.quiz.questions.length, 5)
      assert.equal(studentSession.body.quiz.questions[0].correctOptionIndex, undefined)

      // El alumno marca paradas y responde el test final.
      const progress = await request('/student/progress', {
        method: 'PATCH',
        cookie: studentCookie,
        body: {
          completedStops: studentSession.body.activeRoute.stops.map((s) => s.name),
          routeStatus: 'completed',
        },
      })
      assert.equal(progress.status, 200)
      assert.equal(progress.body.routeStatus, 'completed')

      const submit = await request('/student/quiz/submit', {
        method: 'POST',
        cookie: studentCookie,
        body: { answers: [0, 1, 0, 0, 1] },
      })
      assert.equal(submit.status, 201)
      assert.equal(submit.body.correctCount, 5)
      assert.equal(submit.body.totalQuestions, 5)
      assert.equal(submit.body.scoreTen, 10)
      assert.equal(submit.body.passed, true)

      // El alumno puede consultar el resumen agregado de la clase sin ver nombres de otros compañeros.
      const studentSummary = await request('/student/summary', { cookie: studentCookie })
      assert.equal(studentSummary.status, 200)
      assert.equal(studentSummary.body.routeName, 'Ruta botánica Jardín del Turia')
      assert.equal(studentSummary.body.students, undefined)
      assert.equal(studentSummary.body.summary.submittedCount, 1)
    })

    await t.test('PA 4257: consultar resultados, crear nueva sesión sin borrar histórico y persistencia', async () => {
      const results = await request('/classes/VLC2026/results', { cookie: teacherCookie })
      assert.equal(results.status, 200)
      assert.equal(results.body.quiz.title, 'Cuestionario de 4ºB - Ruta del Turia')
      assert.equal(results.body.summary.submittedCount, 1)
      assert.equal(results.body.summary.passedCount, 1)
      assert.equal(results.body.summary.averageScoreTen, 10)

      const luciaRow = results.body.students.find((s) => s.email === 'lucia@alumnos.es')
      assert.ok(luciaRow)
      assert.equal(luciaRow.routeStatus, 'completed')
      assert.equal(luciaRow.correctCount, 5)
      assert.equal(luciaRow.scoreTen, 10)
      assert.equal(luciaRow.passed, true)

      // Crear nueva sesión de clase sin alterar los datos del grupo anterior.
      const newSession = await request('/classes', {
        method: 'POST',
        cookie: teacherCookie,
        body: { name: '3ºA - IES Lluís Vives', code: 'IES3A26' },
      })
      assert.equal(newSession.status, 201)
      assert.equal(newSession.body.code, 'IES3A26')
      assert.equal(newSession.body.students, 0)

      // Al volver a iniciar sesión, ambas sesiones y resultados persisten intactos.
      const relogin = await request('/auth/login', {
        method: 'POST',
        body: { email: 'profesor.test@edu.gva.es', password: 'Docente2026!', scope: 'academico' },
      })
      assert.equal(relogin.status, 200)
      const sessionsAfterRelogin = await request('/classes', { cookie: relogin.cookie })
      assert.equal(sessionsAfterRelogin.body.length, 2)
      const original = sessionsAfterRelogin.body.find((c) => c.code === 'VLC2026')
      assert.ok(original)
      assert.equal(original.activeRoute.name, 'Ruta botánica Jardín del Turia')
      assert.equal(original.activeQuiz.questionCount, 5)
      assert.equal(original.activeQuiz.submissionsCount, 1)

      const originalResults = await request('/classes/VLC2026/results', { cookie: relogin.cookie })
      assert.equal(originalResults.body.summary.submittedCount, 1)
    })
  } finally {
    server?.close()
    restore()
    await pg.close()
  }
})
