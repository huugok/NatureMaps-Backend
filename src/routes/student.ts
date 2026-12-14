import { Router } from 'express'
import { studentProgressUpdate, studentQuizSubmit, studentSessionGet, studentSummaryGet } from '../controllers/studentController.js'
import { requireAuth, requireStudent } from '../middlewares/auth.js'

export const studentRouter = Router()

studentRouter.use(requireAuth, requireStudent)
studentRouter.get('/session', studentSessionGet)
studentRouter.get('/summary', studentSummaryGet)
studentRouter.patch('/progress', studentProgressUpdate)
studentRouter.post('/quiz/submit', studentQuizSubmit)
