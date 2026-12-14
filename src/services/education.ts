import crypto from 'node:crypto'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../db/index.js'
import {
  classes,
  classQuizzes,
  classStudents,
  quizSubmissions,
  routes,
  studentSessionProgress,
  type PedagogicalStop,
  type QuizQuestion,
  type QuizQuestionType,
  type RouteStop,
  type StudentRouteStatus,
} from '../db/schema.js'
import { classCode } from './auth.js'
import { generateClassCode } from './authCrypto.js'
import { CatalogError } from './catalogError.js'

export interface SessionRouteSummary {
  id: number
  name: string
  theme: string
  shape: string
  lengthCategory: string
  distanceMeters: number
  durationSeconds: number
  stopsCount: number
  description: string
  start: { latitude: number; longitude: number }
  end: { latitude: number; longitude: number }
  stops: RouteStop[]
}

export interface SessionQuizSummary {
  id: number
  title: string
  questionCount: number
  minCorrectAnswers: number
  submissionsCount: number
  updatedAt: string
}

export interface ClassQuizView extends SessionQuizSummary {
  classCode: string
  routeId: number | null
  questions: QuizQuestion[]
}

export interface ClassSessionSummary {
  id: number
  code: string
  name: string
  status: 'active' | 'archived'
  students: number
  activeRoute: SessionRouteSummary | null
  activeQuiz: SessionQuizSummary | null
  pedagogicalNotes: string | null
  pedagogicalStops: PedagogicalStop[] | null
  createdAt: string
  updatedAt: string
}

export interface StudentResultRow {
  id: number
  firstName: string
  lastName: string
  fullName: string
  email: string
  routeStatus: StudentRouteStatus
  completedStopsCount: number
  totalStops: number
  quizSubmitted: boolean
  correctCount: number | null
  totalQuestions: number | null
  scoreTen: number | null
  passed: boolean | null
  submittedAt: string | null
}

export interface SpeciesDiscoveryMetric {
  name: string
  count: number
  percentage: number
}

export interface ClassResultsView {
  classCode: string
  className: string
  status: 'active' | 'archived'
  routeName: string | null
  totalStops: number
  quiz: {
    id: number
    title: string
    totalQuestions: number
    minCorrectAnswers: number
  } | null
  summary: {
    totalStudents: number
    participatingStudents: number
    participationRate: number
    completedRouteCount: number
    completedRouteRate: number
    averageRouteCompletionRate: number
    averageStopsReached: number
    submittedCount: number
    passedCount: number
    averageScoreTen: number | null
    averageCorrectCount: number | null
    speciesDiscoveredCount: number
    totalSpeciesCount: number
  }
  speciesDiscovery: SpeciesDiscoveryMetric[]
  students: StudentResultRow[]
}

export interface StudentQuizQuestionPublic {
  id: string
  type: QuizQuestionType
  prompt: string
  options: string[]
  correctOptionIndex?: number
  explanation?: string
}

export interface StudentSubmissionView {
  quizId: number
  answers: number[]
  correctCount: number
  totalQuestions: number
  minCorrectAnswers: number
  scoreTen: number
  passed: boolean
  submittedAt: string
}

export interface StudentSessionView {
  student: {
    id: number
    firstName: string
    lastName: string
    fullName: string
    email: string
  }
  classSession: {
    code: string
    name: string
    status: 'active' | 'archived'
    pedagogicalNotes: string | null
    pedagogicalStops: PedagogicalStop[] | null
  }
  activeRoute: SessionRouteSummary | null
  progress: {
    routeStatus: StudentRouteStatus
    completedStops: string[]
    totalStops: number
  }
  quiz: {
    id: number
    title: string
    minCorrectAnswers: number
    questions: StudentQuizQuestionPublic[]
  } | null
  submission: StudentSubmissionView | null
}

function toIso(value: Date | string | null | undefined): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString()
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
  }
  return new Date().toISOString()
}

function cleanText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CatalogError(400, `Falta ${label}`)
  }
  const normalized = value.trim().replace(/\s+/g, ' ')
  if (normalized.length > max) {
    throw new CatalogError(400, `${label} es demasiado largo`)
  }
  return normalized
}

function optionalText(value: unknown, label: string, max: number): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new CatalogError(400, `${label} debe ser texto`)
  const normalized = value.trim().replace(/\s+/g, ' ')
  if (normalized.length === 0) return null
  if (normalized.length > max) throw new CatalogError(400, `${label} es demasiado largo`)
  return normalized
}

function toRouteSummary(row: typeof routes.$inferSelect): SessionRouteSummary {
  const stops = Array.isArray(row.stops) ? row.stops : []
  const path = Array.isArray(row.path) ? row.path : []
  const lastPathPoint = path[path.length - 1]
  const lastStop = stops[stops.length - 1]
  const end = lastPathPoint
    ? { latitude: lastPathPoint.latitude, longitude: lastPathPoint.longitude }
    : lastStop
      ? { latitude: lastStop.latitude, longitude: lastStop.longitude }
      : { latitude: row.startLatitude, longitude: row.startLongitude }
  return {
    id: row.id,
    name: row.name,
    theme: row.theme,
    shape: row.shape,
    lengthCategory: row.lengthCategory,
    distanceMeters: row.distanceMeters,
    durationSeconds: row.durationSeconds,
    stopsCount: stops.length,
    description: row.description,
    start: { latitude: row.startLatitude, longitude: row.startLongitude },
    end,
    stops,
  }
}

function parsePedagogicalStops(raw: unknown): PedagogicalStop[] | null {
  if (raw === null || raw === undefined) return null
  if (!Array.isArray(raw)) throw new CatalogError(400, 'Las paradas pedagógicas deben ser una lista')
  if (raw.length > 50) throw new CatalogError(400, 'Demasiadas paradas pedagógicas')
  const parsed: PedagogicalStop[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    if (typeof item !== 'object' || item === null) {
      throw new CatalogError(400, 'Formato de parada pedagógica no válido')
    }
    const record = item as Record<string, unknown>
    const stopIndex = typeof record.stopIndex === 'number' && Number.isInteger(record.stopIndex) && record.stopIndex >= 0
      ? record.stopIndex
      : i
    const name = cleanText(record.name, 'el nombre de la parada', 120)
    const entry: PedagogicalStop = { stopIndex, name }
    if (typeof record.speciesId === 'number' && Number.isInteger(record.speciesId)) {
      entry.speciesId = record.speciesId
    } else if (record.speciesId === null) {
      entry.speciesId = null
    }
    const task = optionalText(record.task, 'la tarea de la parada', 200)
    if (task !== null) entry.task = task
    if (typeof record.required === 'boolean') entry.required = record.required
    parsed.push(entry)
  }
  return parsed
}

function parseQuestions(raw: unknown): QuizQuestion[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new CatalogError(400, 'Añade al menos una pregunta al cuestionario')
  }
  if (raw.length > 50) {
    throw new CatalogError(400, 'El cuestionario admite un máximo de 50 preguntas')
  }
  const questions: QuizQuestion[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    if (typeof item !== 'object' || item === null) {
      throw new CatalogError(400, `La pregunta ${i + 1} no tiene un formato válido`)
    }
    const record = item as Record<string, unknown>
    const type: QuizQuestionType = record.type === 'true_false' ? 'true_false' : 'multiple_choice'
    const prompt = cleanText(record.prompt, `el enunciado de la pregunta ${i + 1}`, 400)
    if (!Array.isArray(record.options) || record.options.length < 2 || record.options.length > 6) {
      throw new CatalogError(400, `La pregunta ${i + 1} debe tener entre 2 y 6 opciones`)
    }
    const options: string[] = []
    for (let j = 0; j < record.options.length; j += 1) {
      options.push(cleanText(record.options[j], `la opción ${j + 1} de la pregunta ${i + 1}`, 200))
    }
    const correctIndex = record.correctOptionIndex
    if (
      typeof correctIndex !== 'number'
      || !Number.isInteger(correctIndex)
      || correctIndex < 0
      || correctIndex >= options.length
    ) {
      throw new CatalogError(400, `Selecciona una respuesta correcta válida en la pregunta ${i + 1}`)
    }
    const id = typeof record.id === 'string' && record.id.trim().length > 0
      ? record.id.trim().slice(0, 64)
      : `q-${crypto.randomBytes(4).toString('hex')}`
    const explanation = optionalText(record.explanation, `la explicación de la pregunta ${i + 1}`, 300)
    const question: QuizQuestion = {
      id,
      type,
      prompt,
      options,
      correctOptionIndex: correctIndex,
    }
    if (explanation !== null) question.explanation = explanation
    questions.push(question)
  }
  return questions
}

async function getOwnedClass(teacherId: number, rawCode: unknown): Promise<typeof classes.$inferSelect> {
  const code = classCode(rawCode)
  const [row] = await db.select().from(classes)
    .where(and(eq(classes.code, code), eq(classes.teacherId, teacherId)))
    .limit(1)
  if (!row) throw new CatalogError(404, 'No tienes ninguna clase con ese código')
  return row
}

async function buildSessionSummaries(classRows: (typeof classes.$inferSelect)[]): Promise<ClassSessionSummary[]> {
  if (classRows.length === 0) return []
  const classIds = classRows.map((c) => c.id)
  const routeIds = [...new Set(classRows.map((c) => c.activeRouteId).filter((id): id is number => id !== null))]

  const [studentRows, routeRows, quizRows] = await Promise.all([
    db.select({ classId: classStudents.classId }).from(classStudents).where(inArray(classStudents.classId, classIds)),
    routeIds.length > 0 ? db.select().from(routes).where(inArray(routes.id, routeIds)) : Promise.resolve([]),
    db.select().from(classQuizzes)
      .where(and(inArray(classQuizzes.classId, classIds), eq(classQuizzes.isActive, true)))
      .orderBy(desc(classQuizzes.updatedAt), desc(classQuizzes.id)),
  ])

  const activeQuizByClass = new Map<number, typeof classQuizzes.$inferSelect>()
  for (const quiz of quizRows) {
    if (!activeQuizByClass.has(quiz.classId)) activeQuizByClass.set(quiz.classId, quiz)
  }

  const activeQuizIds = [...activeQuizByClass.values()].map((q) => q.id)
  const submissionRows = activeQuizIds.length > 0
    ? await db.select({ quizId: quizSubmissions.quizId }).from(quizSubmissions).where(inArray(quizSubmissions.quizId, activeQuizIds))
    : []

  const studentCounts = new Map<number, number>()
  for (const s of studentRows) {
    studentCounts.set(s.classId, (studentCounts.get(s.classId) ?? 0) + 1)
  }

  const submissionCounts = new Map<number, number>()
  for (const sub of submissionRows) {
    submissionCounts.set(sub.quizId, (submissionCounts.get(sub.quizId) ?? 0) + 1)
  }

  const routeById = new Map<number, SessionRouteSummary>()
  for (const r of routeRows) {
    routeById.set(r.id, toRouteSummary(r))
  }

  return classRows.map((c) => {
    const activeRoute = c.activeRouteId !== null ? (routeById.get(c.activeRouteId) ?? null) : null
    const quiz = activeQuizByClass.get(c.id)
    const activeQuiz: SessionQuizSummary | null = quiz
      ? {
          id: quiz.id,
          title: quiz.title,
          questionCount: Array.isArray(quiz.questions) ? quiz.questions.length : 0,
          minCorrectAnswers: quiz.minCorrectAnswers,
          submissionsCount: submissionCounts.get(quiz.id) ?? 0,
          updatedAt: toIso(quiz.updatedAt),
        }
      : null
    return {
      id: c.id,
      code: c.code,
      name: c.name,
      status: c.status === 'archived' ? 'archived' : 'active',
      students: studentCounts.get(c.id) ?? 0,
      activeRoute,
      activeQuiz,
      pedagogicalNotes: c.pedagogicalNotes ?? null,
      pedagogicalStops: Array.isArray(c.pedagogicalStops) ? c.pedagogicalStops : null,
      createdAt: toIso(c.createdAt),
      updatedAt: toIso(c.updatedAt),
    }
  })
}

export async function listTeacherSessions(teacherId: number): Promise<ClassSessionSummary[]> {
  const rows = await db.select().from(classes)
    .where(eq(classes.teacherId, teacherId))
    .orderBy(asc(classes.createdAt), asc(classes.id))
  return buildSessionSummaries(rows)
}

export async function createTeacherSession(teacherId: number, body: Record<string, unknown>): Promise<ClassSessionSummary> {
  const name = cleanText(body.name, 'el nombre de la clase', 80)
  const chosen = body.code === undefined || body.code === '' ? null : classCode(body.code)
  const pedagogicalNotes = optionalText(body.pedagogicalNotes, 'las notas pedagógicas', 300)
  let activeRouteId: number | null = null
  if (body.activeRouteId !== undefined && body.activeRouteId !== null) {
    if (typeof body.activeRouteId !== 'number' || !Number.isInteger(body.activeRouteId) || body.activeRouteId <= 0) {
      throw new CatalogError(400, 'Ruta educativa no válida')
    }
    const [found] = await db.select({ id: routes.id }).from(routes).where(eq(routes.id, body.activeRouteId)).limit(1)
    if (!found) throw new CatalogError(404, 'No existe la ruta seleccionada')
    activeRouteId = found.id
  }

  for (let attempt = 0; attempt < (chosen ? 1 : 5); attempt += 1) {
    const code = chosen ?? generateClassCode()
    const [created] = await db.insert(classes)
      .values({ code, name, teacherId, status: 'active', activeRouteId, pedagogicalNotes })
      .onConflictDoNothing({ target: classes.code })
      .returning()
    if (created) {
      const [summary] = await buildSessionSummaries([created])
      if (summary) return summary
    }
  }
  if (chosen) throw new CatalogError(409, 'Ese código de clase ya está en uso, elige otro')
  throw new CatalogError(503, 'No se pudo generar un código de clase, inténtalo de nuevo')
}

export async function getTeacherSession(teacherId: number, rawCode: unknown): Promise<ClassSessionSummary> {
  const row = await getOwnedClass(teacherId, rawCode)
  const [summary] = await buildSessionSummaries([row])
  if (!summary) throw new CatalogError(404, 'No tienes ninguna clase con ese código')
  return summary
}

export async function updateTeacherSession(
  teacherId: number,
  rawCode: unknown,
  body: Record<string, unknown>,
): Promise<ClassSessionSummary> {
  const existing = await getOwnedClass(teacherId, rawCode)
  const updates: Partial<typeof classes.$inferInsert> = { updatedAt: new Date() }

  if (body.name !== undefined) {
    updates.name = cleanText(body.name, 'el nombre de la clase', 80)
  }
  if (body.status !== undefined) {
    if (body.status !== 'active' && body.status !== 'archived') {
      throw new CatalogError(400, 'Estado de sesión no válido')
    }
    updates.status = body.status
  }
  if (body.activeRouteId !== undefined) {
    if (body.activeRouteId === null) {
      updates.activeRouteId = null
    } else if (typeof body.activeRouteId === 'number' && Number.isInteger(body.activeRouteId) && body.activeRouteId > 0) {
      const [found] = await db.select({ id: routes.id }).from(routes).where(eq(routes.id, body.activeRouteId)).limit(1)
      if (!found) throw new CatalogError(404, 'No existe la ruta seleccionada')
      updates.activeRouteId = found.id
    } else {
      throw new CatalogError(400, 'Ruta educativa no válida')
    }
  }
  if (body.pedagogicalNotes !== undefined) {
    updates.pedagogicalNotes = optionalText(body.pedagogicalNotes, 'las notas pedagógicas', 300)
  }
  if (body.pedagogicalStops !== undefined) {
    updates.pedagogicalStops = parsePedagogicalStops(body.pedagogicalStops)
  }

  const [updated] = await db.update(classes)
    .set(updates)
    .where(eq(classes.id, existing.id))
    .returning()
  if (!updated) throw new CatalogError(404, 'No tienes ninguna clase con ese código')
  const [summary] = await buildSessionSummaries([updated])
  if (!summary) throw new CatalogError(404, 'No tienes ninguna clase con ese código')
  return summary
}

export async function removeStudent(teacherId: number, rawCode: unknown, rawStudentId: unknown): Promise<void> {
  const existing = await getOwnedClass(teacherId, rawCode)
  const studentId = typeof rawStudentId === 'string' && /^\d+$/.test(rawStudentId) ? Number(rawStudentId) : Number(rawStudentId)
  if (!Number.isInteger(studentId) || studentId <= 0) {
    throw new CatalogError(400, 'Identificador de alumno no válido')
  }
  const deleted = await db.delete(classStudents)
    .where(and(eq(classStudents.id, studentId), eq(classStudents.classId, existing.id)))
    .returning({ id: classStudents.id })
  if (deleted.length === 0) throw new CatalogError(404, 'No se encontró ese alumno en la clase')
}

export async function getSessionQuiz(teacherId: number, rawCode: unknown): Promise<ClassQuizView | null> {
  const existing = await getOwnedClass(teacherId, rawCode)
  const [quiz] = await db.select().from(classQuizzes)
    .where(and(eq(classQuizzes.classId, existing.id), eq(classQuizzes.isActive, true)))
    .orderBy(desc(classQuizzes.updatedAt), desc(classQuizzes.id))
    .limit(1)
  if (!quiz) return null
  const submissions = await db.select({ id: quizSubmissions.id })
    .from(quizSubmissions)
    .where(eq(quizSubmissions.quizId, quiz.id))
  const questions = Array.isArray(quiz.questions) ? quiz.questions : []
  return {
    id: quiz.id,
    classCode: existing.code,
    routeId: quiz.routeId ?? null,
    title: quiz.title,
    questionCount: questions.length,
    minCorrectAnswers: quiz.minCorrectAnswers,
    submissionsCount: submissions.length,
    questions,
    updatedAt: toIso(quiz.updatedAt),
  }
}

export async function saveSessionQuiz(
  teacherId: number,
  rawCode: unknown,
  body: Record<string, unknown>,
): Promise<ClassQuizView> {
  const existing = await getOwnedClass(teacherId, rawCode)
  const title = cleanText(body.title, 'el título del cuestionario', 160)
  const questions = parseQuestions(body.questions)
  const rawMin = body.minCorrectAnswers
  const minCorrectAnswers = rawMin === undefined
    ? Math.max(1, Math.ceil(questions.length * 0.6))
    : (typeof rawMin === 'number' && Number.isInteger(rawMin) ? rawMin : Number.NaN)

  if (!Number.isInteger(minCorrectAnswers) || minCorrectAnswers < 1 || minCorrectAnswers > questions.length) {
    throw new CatalogError(400, `El mínimo de aciertos debe estar entre 1 y ${questions.length}`)
  }

  const [current] = await db.select().from(classQuizzes)
    .where(and(eq(classQuizzes.classId, existing.id), eq(classQuizzes.isActive, true)))
    .orderBy(desc(classQuizzes.updatedAt), desc(classQuizzes.id))
    .limit(1)

  const now = new Date()
  let saved: typeof classQuizzes.$inferSelect | undefined

  if (current && body.replace !== true) {
    const [updated] = await db.update(classQuizzes)
      .set({
        title,
        minCorrectAnswers,
        questions,
        routeId: existing.activeRouteId,
        updatedAt: now,
      })
      .where(eq(classQuizzes.id, current.id))
      .returning()
    saved = updated
  } else {
    if (current) {
      await db.update(classQuizzes).set({ isActive: false, updatedAt: now }).where(eq(classQuizzes.id, current.id))
    }
    const [inserted] = await db.insert(classQuizzes)
      .values({
        classId: existing.id,
        routeId: existing.activeRouteId,
        title,
        minCorrectAnswers,
        questions,
        isActive: true,
        updatedAt: now,
      })
      .returning()
    saved = inserted
  }

  await db.update(classes).set({ updatedAt: now }).where(eq(classes.id, existing.id))
  if (!saved) throw new CatalogError(500, 'No se pudo guardar el cuestionario')

  const submissions = await db.select({ id: quizSubmissions.id })
    .from(quizSubmissions)
    .where(eq(quizSubmissions.quizId, saved.id))

  return {
    id: saved.id,
    classCode: existing.code,
    routeId: saved.routeId ?? null,
    title: saved.title,
    questionCount: questions.length,
    minCorrectAnswers: saved.minCorrectAnswers,
    submissionsCount: submissions.length,
    questions,
    updatedAt: toIso(saved.updatedAt),
  }
}

export async function getSessionResults(teacherId: number, rawCode: unknown): Promise<ClassResultsView> {
  const existing = await getOwnedClass(teacherId, rawCode)
  const [students, progressRows, activeQuizRows] = await Promise.all([
    db.select().from(classStudents)
      .where(eq(classStudents.classId, existing.id))
      .orderBy(asc(classStudents.lastName), asc(classStudents.firstName)),
    db.select().from(studentSessionProgress).where(eq(studentSessionProgress.classId, existing.id)),
    db.select().from(classQuizzes)
      .where(and(eq(classQuizzes.classId, existing.id), eq(classQuizzes.isActive, true)))
      .orderBy(desc(classQuizzes.updatedAt), desc(classQuizzes.id))
      .limit(1),
  ])

  const quiz = activeQuizRows[0] ?? null
  const routeIdToLoad = existing.activeRouteId ?? quiz?.routeId ?? null
  const [routeRow] = routeIdToLoad !== null
    ? await db.select().from(routes).where(eq(routes.id, routeIdToLoad)).limit(1)
    : []
  const routeStops = Array.isArray(routeRow?.stops) ? routeRow.stops : []
  const configuredStops = Array.isArray(existing.pedagogicalStops) && existing.pedagogicalStops.length > 0
    ? existing.pedagogicalStops.map((s) => s.name)
    : routeStops.map((s) => s.name)

  const submissions = quiz
    ? await db.select().from(quizSubmissions).where(eq(quizSubmissions.quizId, quiz.id))
    : []

  const progressByStudent = new Map(progressRows.map((p) => [p.studentId, p]))
  const submissionByStudent = new Map(submissions.map((s) => [s.studentId, s]))

  const totalStops = configuredStops.length > 0
    ? configuredStops.length
    : Math.max(0, ...progressRows.map((p) => p.totalStops))

  const studentResults: StudentResultRow[] = students.map((student) => {
    const progress = progressByStudent.get(student.id)
    const submission = submissionByStudent.get(student.id)
    const completedList = Array.isArray(progress?.completedStops) ? progress.completedStops : []
    const rowTotalStops = totalStops > 0 ? totalStops : (progress?.totalStops ?? 0)
    const routeStatus: StudentRouteStatus = progress?.routeStatus
      ?? (submission ? 'completed' : 'not_started')
    return {
      id: student.id,
      firstName: student.firstName,
      lastName: student.lastName,
      fullName: `${student.firstName} ${student.lastName}`,
      email: student.email,
      routeStatus,
      completedStopsCount: Math.min(completedList.length, rowTotalStops || completedList.length),
      totalStops: rowTotalStops,
      quizSubmitted: Boolean(submission),
      correctCount: submission ? submission.correctCount : null,
      totalQuestions: submission ? submission.totalQuestions : null,
      scoreTen: submission ? Number(submission.scoreTen.toFixed(1)) : null,
      passed: submission ? submission.passed : null,
      submittedAt: submission ? toIso(submission.submittedAt) : null,
    }
  })

  const totalStudents = studentResults.length
  const participatingStudents = studentResults.filter(
    (s) => s.routeStatus !== 'not_started' || s.quizSubmitted || s.completedStopsCount > 0,
  ).length
  const completedRouteCount = studentResults.filter((s) => s.routeStatus === 'completed').length
  const submittedRows = studentResults.filter((s) => s.quizSubmitted && s.scoreTen !== null)
  const passedCount = submittedRows.filter((s) => s.passed === true).length

  const participationRate = totalStudents > 0 ? Math.round((participatingStudents / totalStudents) * 100) : 0
  const completedRouteRate = totalStudents > 0 ? Math.round((completedRouteCount / totalStudents) * 100) : 0

  let averageStopsReached = 0
  let averageRouteCompletionRate = 0
  if (totalStudents > 0 && totalStops > 0) {
    const sumStops = studentResults.reduce((acc, s) => {
      const stopsReached = s.routeStatus === 'completed' ? totalStops : s.completedStopsCount
      return acc + Math.min(stopsReached, totalStops)
    }, 0)
    averageStopsReached = Math.round((sumStops / totalStudents) * 10) / 10
    averageRouteCompletionRate = Math.round((sumStops / (totalStudents * totalStops)) * 100)
  } else if (totalStudents > 0) {
    averageRouteCompletionRate = completedRouteRate
  }

  const averageScoreTen = submittedRows.length > 0
    ? Math.round((submittedRows.reduce((acc, s) => acc + (s.scoreTen ?? 0), 0) / submittedRows.length) * 10) / 10
    : null
  const averageCorrectCount = submittedRows.length > 0
    ? Math.round((submittedRows.reduce((acc, s) => acc + (s.correctCount ?? 0), 0) / submittedRows.length) * 10) / 10
    : null

  // Métrica de especies / paradas descubiertas por la clase (Mockup 1.3.3).
  const speciesCounts = new Map<string, number>()
  for (const name of configuredStops) speciesCounts.set(name, 0)
  for (const progress of progressRows) {
    const uniqueStops = new Set(Array.isArray(progress.completedStops) ? progress.completedStops : [])
    for (const stopName of uniqueStops) {
      if (stopName.trim().length === 0) continue
      speciesCounts.set(stopName, (speciesCounts.get(stopName) ?? 0) + 1)
    }
  }
  const speciesDiscovery: SpeciesDiscoveryMetric[] = [...speciesCounts.entries()]
    .map(([name, count]) => ({
      name,
      count,
      percentage: totalStudents > 0 ? Math.min(100, Math.round((count / totalStudents) * 100)) : 0,
    }))
    .sort((a, b) => b.percentage - a.percentage || a.name.localeCompare(b.name, 'es'))

  const speciesDiscoveredCount = speciesDiscovery.filter((s) => s.count > 0).length
  const totalSpeciesCount = speciesDiscovery.length

  return {
    classCode: existing.code,
    className: existing.name,
    status: existing.status === 'archived' ? 'archived' : 'active',
    routeName: routeRow?.name ?? null,
    totalStops,
    quiz: quiz
      ? {
          id: quiz.id,
          title: quiz.title,
          totalQuestions: Array.isArray(quiz.questions) ? quiz.questions.length : 0,
          minCorrectAnswers: quiz.minCorrectAnswers,
        }
      : null,
    summary: {
      totalStudents,
      participatingStudents,
      participationRate,
      completedRouteCount,
      completedRouteRate,
      averageRouteCompletionRate,
      averageStopsReached,
      submittedCount: submittedRows.length,
      passedCount,
      averageScoreTen,
      averageCorrectCount,
      speciesDiscoveredCount,
      totalSpeciesCount,
    },
    speciesDiscovery,
    students: studentResults,
  }
}

// --- Sesión educativa del alumno (PA 4256 Observación) --------------------------------

export interface StudentClassSummaryView {
  classCode: string
  className: string
  routeName: string | null
  totalStops: number
  summary: ClassResultsView['summary']
  speciesDiscovery: SpeciesDiscoveryMetric[]
}

/** Resumen agregado de la clase visible desde el modo alumno (sin datos individuales de compañeros). */
export async function getStudentClassSummary(studentId: number): Promise<StudentClassSummaryView> {
  const [studentRow] = await db.select().from(classStudents).where(eq(classStudents.id, studentId)).limit(1)
  if (!studentRow) throw new CatalogError(404, 'No se encontró la ficha del alumno')
  const [classRow] = await db.select().from(classes).where(eq(classes.id, studentRow.classId)).limit(1)
  if (!classRow) throw new CatalogError(404, 'No se encontró la sesión de clase')

  const full = await getSessionResults(classRow.teacherId, classRow.code)
  return {
    classCode: full.classCode,
    className: full.className,
    routeName: full.routeName,
    totalStops: full.totalStops,
    summary: full.summary,
    speciesDiscovery: full.speciesDiscovery,
  }
}

export async function getStudentSession(studentId: number): Promise<StudentSessionView> {
  const [studentRow] = await db.select().from(classStudents).where(eq(classStudents.id, studentId)).limit(1)
  if (!studentRow) throw new CatalogError(404, 'No se encontró la ficha del alumno')

  const [classRow] = await db.select().from(classes).where(eq(classes.id, studentRow.classId)).limit(1)
  if (!classRow) throw new CatalogError(404, 'No se encontró la sesión de clase')

  const [routeRows, quizRows, progressRows] = await Promise.all([
    classRow.activeRouteId !== null
      ? db.select().from(routes).where(eq(routes.id, classRow.activeRouteId)).limit(1)
      : Promise.resolve([]),
    db.select().from(classQuizzes)
      .where(and(eq(classQuizzes.classId, classRow.id), eq(classQuizzes.isActive, true)))
      .orderBy(desc(classQuizzes.updatedAt), desc(classQuizzes.id))
      .limit(1),
    db.select().from(studentSessionProgress)
      .where(and(eq(studentSessionProgress.classId, classRow.id), eq(studentSessionProgress.studentId, studentRow.id)))
      .limit(1),
  ])

  const activeRoute = routeRows[0] ? toRouteSummary(routeRows[0]) : null
  const quiz = quizRows[0] ?? null
  const progress = progressRows[0] ?? null

  const [submissionRow] = quiz
    ? await db.select().from(quizSubmissions)
        .where(and(eq(quizSubmissions.quizId, quiz.id), eq(quizSubmissions.studentId, studentRow.id)))
        .limit(1)
    : []

  const totalStops = Array.isArray(classRow.pedagogicalStops) && classRow.pedagogicalStops.length > 0
    ? classRow.pedagogicalStops.length
    : (activeRoute?.stopsCount ?? 0)

  const publicQuestions: StudentQuizQuestionPublic[] = quiz && Array.isArray(quiz.questions)
    ? quiz.questions.map((q) => {
        const base: StudentQuizQuestionPublic = {
          id: q.id,
          type: q.type,
          prompt: q.prompt,
          options: q.options,
        }
        if (submissionRow) {
          base.correctOptionIndex = q.correctOptionIndex
          if (q.explanation) base.explanation = q.explanation
        }
        return base
      })
    : []

  return {
    student: {
      id: studentRow.id,
      firstName: studentRow.firstName,
      lastName: studentRow.lastName,
      fullName: `${studentRow.firstName} ${studentRow.lastName}`,
      email: studentRow.email,
    },
    classSession: {
      code: classRow.code,
      name: classRow.name,
      status: classRow.status === 'archived' ? 'archived' : 'active',
      pedagogicalNotes: classRow.pedagogicalNotes ?? null,
      pedagogicalStops: Array.isArray(classRow.pedagogicalStops) ? classRow.pedagogicalStops : null,
    },
    activeRoute,
    progress: {
      routeStatus: progress?.routeStatus ?? 'not_started',
      completedStops: Array.isArray(progress?.completedStops) ? progress.completedStops : [],
      totalStops,
    },
    quiz: quiz
      ? {
          id: quiz.id,
          title: quiz.title,
          minCorrectAnswers: quiz.minCorrectAnswers,
          questions: publicQuestions,
        }
      : null,
    submission: submissionRow && quiz
      ? {
          quizId: quiz.id,
          answers: Array.isArray(submissionRow.answers) ? submissionRow.answers : [],
          correctCount: submissionRow.correctCount,
          totalQuestions: submissionRow.totalQuestions,
          minCorrectAnswers: quiz.minCorrectAnswers,
          scoreTen: Number(submissionRow.scoreTen.toFixed(1)),
          passed: submissionRow.passed,
          submittedAt: toIso(submissionRow.submittedAt),
        }
      : null,
  }
}

export async function updateStudentProgress(
  studentId: number,
  body: Record<string, unknown>,
): Promise<StudentSessionView['progress']> {
  const [studentRow] = await db.select().from(classStudents).where(eq(classStudents.id, studentId)).limit(1)
  if (!studentRow) throw new CatalogError(404, 'No se encontró la ficha del alumno')
  const [classRow] = await db.select().from(classes).where(eq(classes.id, studentRow.classId)).limit(1)
  if (!classRow) throw new CatalogError(404, 'No se encontró la sesión de clase')

  const [routeRow] = classRow.activeRouteId !== null
    ? await db.select().from(routes).where(eq(routes.id, classRow.activeRouteId)).limit(1)
    : []
  const routeStops = Array.isArray(routeRow?.stops) ? routeRow.stops : []
  const totalStops = Array.isArray(classRow.pedagogicalStops) && classRow.pedagogicalStops.length > 0
    ? classRow.pedagogicalStops.length
    : routeStops.length

  if (!Array.isArray(body.completedStops)) {
    throw new CatalogError(400, 'completedStops debe ser una lista')
  }
  const completedStops = [...new Set(
    body.completedStops
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map((s) => s.trim().slice(0, 120)),
  )]

  let routeStatus: StudentRouteStatus = 'not_started'
  if (body.routeStatus === 'completed' || (totalStops > 0 && completedStops.length >= totalStops)) {
    routeStatus = 'completed'
  } else if (body.routeStatus === 'in_progress' || completedStops.length > 0) {
    routeStatus = 'in_progress'
  }

  const now = new Date()
  await db.insert(studentSessionProgress)
    .values({
      classId: classRow.id,
      studentId: studentRow.id,
      routeId: classRow.activeRouteId,
      routeStatus,
      completedStops,
      totalStops,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [studentSessionProgress.classId, studentSessionProgress.studentId],
      set: {
        routeId: classRow.activeRouteId,
        routeStatus,
        completedStops,
        totalStops,
        updatedAt: now,
      },
    })

  return { routeStatus, completedStops, totalStops }
}

export async function submitStudentQuiz(
  studentId: number,
  body: Record<string, unknown>,
): Promise<StudentSubmissionView> {
  const [studentRow] = await db.select().from(classStudents).where(eq(classStudents.id, studentId)).limit(1)
  if (!studentRow) throw new CatalogError(404, 'No se encontró la ficha del alumno')
  const [classRow] = await db.select().from(classes).where(eq(classes.id, studentRow.classId)).limit(1)
  if (!classRow) throw new CatalogError(404, 'No se encontró la sesión de clase')

  const [quiz] = await db.select().from(classQuizzes)
    .where(and(eq(classQuizzes.classId, classRow.id), eq(classQuizzes.isActive, true)))
    .orderBy(desc(classQuizzes.updatedAt), desc(classQuizzes.id))
    .limit(1)
  if (!quiz) throw new CatalogError(404, 'No hay ningún cuestionario activo asignado a tu clase')

  const questions = Array.isArray(quiz.questions) ? quiz.questions : []
  if (!Array.isArray(body.answers) || body.answers.length !== questions.length) {
    throw new CatalogError(400, `Debes responder todas las preguntas (${questions.length})`)
  }

  const answers: number[] = []
  let correctCount = 0
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i]!
    const selected = body.answers[i]
    if (typeof selected !== 'number' || !Number.isInteger(selected) || selected < 0 || selected >= q.options.length) {
      throw new CatalogError(400, `Respuesta no válida en la pregunta ${i + 1}`)
    }
    answers.push(selected)
    if (selected === q.correctOptionIndex) correctCount += 1
  }

  const totalQuestions = questions.length
  const scoreTen = Math.round((correctCount / totalQuestions) * 100) / 10
  const passed = correctCount >= quiz.minCorrectAnswers
  const now = new Date()

  const [saved] = await db.insert(quizSubmissions)
    .values({
      quizId: quiz.id,
      classId: classRow.id,
      studentId: studentRow.id,
      answers,
      correctCount,
      totalQuestions,
      scoreTen,
      passed,
      submittedAt: now,
    })
    .onConflictDoUpdate({
      target: [quizSubmissions.quizId, quizSubmissions.studentId],
      set: {
        answers,
        correctCount,
        totalQuestions,
        scoreTen,
        passed,
        submittedAt: now,
      },
    })
    .returning()

  if (!saved) throw new CatalogError(500, 'No se pudo guardar el resultado del cuestionario')

  // Asegurar que exista registro de progreso si el alumno completó el test final.
  const [existingProgress] = await db.select().from(studentSessionProgress)
    .where(and(eq(studentSessionProgress.classId, classRow.id), eq(studentSessionProgress.studentId, studentRow.id)))
    .limit(1)
  if (!existingProgress) {
    const [routeRow] = classRow.activeRouteId !== null
      ? await db.select().from(routes).where(eq(routes.id, classRow.activeRouteId)).limit(1)
      : []
    const routeStops = Array.isArray(routeRow?.stops) ? routeRow.stops : []
    await db.insert(studentSessionProgress)
      .values({
        classId: classRow.id,
        studentId: studentRow.id,
        routeId: classRow.activeRouteId,
        routeStatus: 'completed',
        completedStops: routeStops.map((s) => s.name),
        totalStops: routeStops.length,
        updatedAt: now,
      })
      .onConflictDoNothing()
  }

  return {
    quizId: quiz.id,
    answers,
    correctCount: saved.correctCount,
    totalQuestions: saved.totalQuestions,
    minCorrectAnswers: quiz.minCorrectAnswers,
    scoreTen: Number(saved.scoreTen.toFixed(1)),
    passed: saved.passed,
    submittedAt: toIso(saved.submittedAt),
  }
}
