import type { Request, Response } from 'express'
import type * as auth from '../services/auth.js'
import * as education from '../services/education.js'
import { handle, sendError } from './params.js'

function studentId(res: Response): number {
  return (res.locals.user as auth.StudentView).id
}

function body(req: Request): Record<string, unknown> {
  return typeof req.body === 'object' && req.body !== null ? req.body as Record<string, unknown> : {}
}

/** GET /student/session — ruta activa, progreso y test asignado al alumno. */
export const studentSessionGet = handle(async (_req: Request, res: Response) => {
  try { res.json(await education.getStudentSession(studentId(res))) } catch (error) { sendError(res, error) }
})

/** GET /student/summary — resumen agregado de clase visible para el alumno (sin identificar compañeros). */
export const studentSummaryGet = handle(async (_req: Request, res: Response) => {
  try { res.json(await education.getStudentClassSummary(studentId(res))) } catch (error) { sendError(res, error) }
})

/** PATCH /student/progress — guarda las paradas completadas por el alumno. */
export const studentProgressUpdate = handle(async (req: Request, res: Response) => {
  try { res.json(await education.updateStudentProgress(studentId(res), body(req))) } catch (error) { sendError(res, error) }
})

/** POST /student/quiz/submit — entrega las respuestas del test final de la sesión. */
export const studentQuizSubmit = handle(async (req: Request, res: Response) => {
  try { res.status(201).json(await education.submitStudentQuiz(studentId(res), body(req))) } catch (error) { sendError(res, error) }
})
