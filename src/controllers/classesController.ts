import type { Request, Response } from 'express'
import * as auth from '../services/auth.js'
import * as education from '../services/education.js'
import { handle, sendError } from './params.js'

// Gestión de sesiones educativas, rutas pedagógicas, alumnos, tests y resultados del profesor.

function teacherId(res: Response): number {
  return (res.locals.user as auth.AccountView).id
}

function body(req: Request): Record<string, unknown> {
  return typeof req.body === 'object' && req.body !== null ? req.body as Record<string, unknown> : {}
}

/** GET /classes — sesiones de clase del profesor con ruta activa, test y alumnos. */
export const classesList = handle(async (_req: Request, res: Response) => {
  try { res.json(await education.listTeacherSessions(teacherId(res))) } catch (error) { sendError(res, error) }
})

/** POST /classes — { name, code?, activeRouteId?, pedagogicalNotes? }. */
export const classCreate = handle(async (req: Request, res: Response) => {
  try { res.status(201).json(await education.createTeacherSession(teacherId(res), body(req))) } catch (error) { sendError(res, error) }
})

/** GET /classes/:code — detalle completo de una sesión de clase. */
export const classDetail = handle(async (req: Request, res: Response) => {
  try { res.json(await education.getTeacherSession(teacherId(res), req.params.code)) } catch (error) { sendError(res, error) }
})

/** PATCH /classes/:code — actualiza nombre, estado, ruta activa o paradas pedagógicas. */
export const classUpdate = handle(async (req: Request, res: Response) => {
  try { res.json(await education.updateTeacherSession(teacherId(res), req.params.code, body(req))) } catch (error) { sendError(res, error) }
})

/** GET /classes/:code/students */
export const classStudentsList = handle(async (req: Request, res: Response) => {
  try { res.json(await auth.listStudents(teacherId(res), req.params.code)) } catch (error) { sendError(res, error) }
})

/** POST /classes/:code/students — { firstName, lastName, email } */
export const classStudentAdd = handle(async (req: Request, res: Response) => {
  try {
    res.status(201).json(await auth.addStudent(teacherId(res), req.params.code, body(req)))
  } catch (error) { sendError(res, error) }
})

/** DELETE /classes/:code/students/:studentId */
export const classStudentRemove = handle(async (req: Request, res: Response) => {
  try {
    await education.removeStudent(teacherId(res), req.params.code, req.params.studentId)
    res.status(204).end()
  } catch (error) { sendError(res, error) }
})

/** GET /classes/:code/quiz — cuestionario activo de la sesión. */
export const classQuizGet = handle(async (req: Request, res: Response) => {
  try { res.json(await education.getSessionQuiz(teacherId(res), req.params.code)) } catch (error) { sendError(res, error) }
})

/** PUT /classes/:code/quiz — crea o actualiza el cuestionario de la sesión. */
export const classQuizSave = handle(async (req: Request, res: Response) => {
  try { res.json(await education.saveSessionQuiz(teacherId(res), req.params.code, body(req))) } catch (error) { sendError(res, error) }
})

/** GET /classes/:code/results — resumen de clase y calificaciones de los alumnos. */
export const classResultsGet = handle(async (req: Request, res: Response) => {
  try { res.json(await education.getSessionResults(teacherId(res), req.params.code)) } catch (error) { sendError(res, error) }
})
