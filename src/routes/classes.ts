import { Router } from 'express'
import {
  classCreate,
  classDetail,
  classesList,
  classQuizGet,
  classQuizSave,
  classResultsGet,
  classStudentAdd,
  classStudentRemove,
  classStudentsList,
  classUpdate,
} from '../controllers/classesController.js'
import { requireAuth, requireTeacher } from '../middlewares/auth.js'

export const classesRouter = Router()

classesRouter.use(requireAuth, requireTeacher)
classesRouter.get('/', classesList)
classesRouter.post('/', classCreate)
classesRouter.get('/:code', classDetail)
classesRouter.patch('/:code', classUpdate)
classesRouter.get('/:code/students', classStudentsList)
classesRouter.post('/:code/students', classStudentAdd)
classesRouter.delete('/:code/students/:studentId', classStudentRemove)
classesRouter.get('/:code/quiz', classQuizGet)
classesRouter.put('/:code/quiz', classQuizSave)
classesRouter.get('/:code/results', classResultsGet)
