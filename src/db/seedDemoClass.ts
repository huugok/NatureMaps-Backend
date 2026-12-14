import { eq } from 'drizzle-orm'
import { db } from './index.js'
import { routes, type RoutePoint, type RouteStop } from './schema.js'
import { addStudent, register } from '../services/auth.js'
import {
  createTeacherSession,
  saveSessionQuiz,
  submitStudentQuiz,
  updateStudentProgress,
  updateTeacherSession,
} from '../services/education.js'

// Datos de demostración para probar el modo educativo en local (`npm run dev:local` y
// `npm run dev:snapshot`): docente institucional (@edu.gva.es), rutas botánicas educativas,
// sesión de clase 4ºB - IES Lluís Vives, alumnado, test y entregas de ejemplo.
// Solo para la base en memoria: nunca ejecutar contra Neon.
export const DEMO = {
  teacher: {
    name: 'Profesora Ana',
    email: 'profesor.test@edu.gva.es',
    password: 'Docente2026!',
  },
  className: '4ºB - IES Lluís Vives',
  classCode: 'VLC2026',
  students: [
    { firstName: 'Lucía', lastName: 'García Pérez', email: 'lucia@alumnos.es' },
    { firstName: 'Marc', lastName: 'Ferrer Soler', email: 'marc.ferrer@alumnos.es' },
    { firstName: 'Sofía', lastName: 'Navarro Vidal', email: 'sofia.navarro@alumnos.es' },
    { firstName: 'Pau', lastName: 'Martínez Grau', email: 'pau.martinez@alumnos.es' },
    { firstName: 'Clara', lastName: 'Romero Camps', email: 'clara.romero@alumnos.es' },
  ],
}

interface SeedRouteInput {
  name: string
  theme: 'botanica'
  shape: 'circular' | 'lineal'
  lengthCategory: 'corta' | 'media'
  distanceMeters: number
  durationSeconds: number
  description: string
  stops: RouteStop[]
  path: RoutePoint[]
}

const DEMO_EDUCATIONAL_ROUTES: SeedRouteInput[] = [
  {
    name: 'Jardín de las Hespérides',
    theme: 'botanica',
    shape: 'circular',
    lengthCategory: 'corta',
    distanceMeters: 2100,
    durationSeconds: 1800,
    description: 'Recorrido botánico escolar por el Jardín de las Hespérides con cítricos, jacarandas y especies mediterráneas singulares.',
    stops: [
      { kind: 'planta', id: 9101, name: 'Jacaranda mimosifolia', latitude: 39.4765, longitude: -0.3868, speciesId: null },
      { kind: 'planta', id: 9102, name: 'Hibiscus rosa-sinensis', latitude: 39.4769, longitude: -0.3863, speciesId: null },
      { kind: 'planta', id: 9103, name: 'Phoenix dactylifera', latitude: 39.4773, longitude: -0.3859, speciesId: null },
      { kind: 'planta', id: 9104, name: 'Ficus microcarpa', latitude: 39.4776, longitude: -0.3865, speciesId: null },
      { kind: 'planta', id: 9105, name: 'Citrus × aurantium', latitude: 39.4771, longitude: -0.3872, speciesId: null },
      { kind: 'planta', id: 9106, name: 'Laurus nobilis', latitude: 39.4766, longitude: -0.3871, speciesId: null },
    ],
    path: [
      { latitude: 39.4765, longitude: -0.3868 },
      { latitude: 39.4769, longitude: -0.3863 },
      { latitude: 39.4773, longitude: -0.3859 },
      { latitude: 39.4776, longitude: -0.3865 },
      { latitude: 39.4771, longitude: -0.3872 },
      { latitude: 39.4766, longitude: -0.3871 },
    ],
  },
  {
    name: 'Ruta botánica Jardín del Turia',
    theme: 'botanica',
    shape: 'lineal',
    lengthCategory: 'media',
    distanceMeters: 3200,
    durationSeconds: 2700,
    description: 'Itinerario pedagógico de 3,2 km a lo largo del antiguo cauce del Turia con 8 paradas botánicas clave de Valencia.',
    stops: [
      { kind: 'planta', id: 9201, name: 'Citrus × aurantium (Naranjo amargo)', latitude: 39.4752, longitude: -0.3775, speciesId: null },
      { kind: 'planta', id: 9202, name: 'Ficus macrophylla', latitude: 39.4744, longitude: -0.3738, speciesId: null },
      { kind: 'planta', id: 9203, name: 'Jacaranda mimosifolia', latitude: 39.4731, longitude: -0.3702, speciesId: null },
      { kind: 'planta', id: 9204, name: 'Chorisia speciosa (Palo borracho)', latitude: 39.4716, longitude: -0.3674, speciesId: null },
      { kind: 'planta', id: 9205, name: 'Phoenix canariensis', latitude: 39.4694, longitude: -0.3652, speciesId: null },
      { kind: 'planta', id: 9206, name: 'Pinus halepensis (Pino carrasco)', latitude: 39.4668, longitude: -0.3631, speciesId: null },
      { kind: 'planta', id: 9207, name: 'Olea europaea (Olivo)', latitude: 39.4643, longitude: -0.3609, speciesId: null },
      { kind: 'planta', id: 9208, name: 'Ceratonia siliqua (Algarrobo)', latitude: 39.4622, longitude: -0.3585, speciesId: null },
    ],
    path: [
      { latitude: 39.4752, longitude: -0.3775 },
      { latitude: 39.4744, longitude: -0.3738 },
      { latitude: 39.4731, longitude: -0.3702 },
      { latitude: 39.4716, longitude: -0.3674 },
      { latitude: 39.4694, longitude: -0.3652 },
      { latitude: 39.4668, longitude: -0.3631 },
      { latitude: 39.4643, longitude: -0.3609 },
      { latitude: 39.4622, longitude: -0.3585 },
    ],
  },
]

async function ensureEducationalRoutes(): Promise<Map<string, number>> {
  const ids = new Map<string, number>()
  for (const def of DEMO_EDUCATIONAL_ROUTES) {
    const [existing] = await db.select({ id: routes.id }).from(routes).where(eq(routes.name, def.name)).limit(1)
    if (existing) {
      ids.set(def.name, existing.id)
      continue
    }
    const start = def.path[0]!
    const [inserted] = await db.insert(routes).values({
      name: def.name,
      theme: def.theme,
      shape: def.shape,
      lengthCategory: def.lengthCategory,
      distanceMeters: def.distanceMeters,
      durationSeconds: def.durationSeconds,
      startLatitude: start.latitude,
      startLongitude: start.longitude,
      description: def.description,
      stops: def.stops,
      path: def.path,
      userId: 1,
      origin: 'Predeterminado',
    }).returning({ id: routes.id })
    if (inserted) ids.set(def.name, inserted.id)
  }
  return ids
}

export async function seedDemoClass(): Promise<string> {
  const routeIds = await ensureEducationalRoutes()
  const hesperidesId = routeIds.get('Jardín de las Hespérides') ?? null
  const teacher = await register({ ...DEMO.teacher, isTeacher: true, acceptTerms: true })

  await createTeacherSession(teacher.id, {
    name: DEMO.className,
    code: DEMO.classCode,
    activeRouteId: hesperidesId,
    pedagogicalNotes: 'Ciencias Naturales — Tema 4: Ecosistemas y biodiversidad urbana',
  })

  if (hesperidesId !== null) {
    await updateTeacherSession(teacher.id, DEMO.classCode, {
      pedagogicalStops: DEMO_EDUCATIONAL_ROUTES[0]!.stops.map((stop, index) => ({
        stopIndex: index,
        name: stop.name,
        speciesId: stop.speciesId,
        task: `Observar y fotografiar ${stop.name}`,
        required: true,
      })),
    })
  }

  const createdStudents = []
  for (const student of DEMO.students) {
    createdStudents.push(await addStudent(teacher.id, DEMO.classCode, student))
  }

  await saveSessionQuiz(teacher.id, DEMO.classCode, {
    title: 'Cuestionario de 4ºB - Jardín de las Hespérides',
    minCorrectAnswers: 3,
    questions: [
      {
        id: 'demo-q1',
        type: 'multiple_choice',
        prompt: '¿Cuál es el nombre científico del naranjo amargo?',
        options: ['Citrus × aurantium', 'Ficus microcarpa', 'Laurus nobilis', 'Olea europaea'],
        correctOptionIndex: 0,
      },
      {
        id: 'demo-q2',
        type: 'true_false',
        prompt: 'El Ficus microcarpa es una especie originaria de Asia.',
        options: ['Verdadero', 'Falso'],
        correctOptionIndex: 0,
      },
      {
        id: 'demo-q3',
        type: 'multiple_choice',
        prompt: '¿Qué especie del recorrido destaca por su floración violeta en primavera?',
        options: ['Jacaranda mimosifolia', 'Laurus nobilis', 'Phoenix dactylifera', 'Pinus halepensis'],
        correctOptionIndex: 0,
      },
      {
        id: 'demo-q4',
        type: 'multiple_choice',
        prompt: '¿A qué especie corresponde la palmera datilera del jardín?',
        options: ['Phoenix dactylifera', 'Hibiscus rosa-sinensis', 'Citrus × aurantium', 'Ficus microcarpa'],
        correctOptionIndex: 0,
      },
    ],
  })

  // Progreso y entregas iniciales para 3 alumnos (Lucía queda pendiente para probar en vivo).
  const stopNames = DEMO_EDUCATIONAL_ROUTES[0]!.stops.map((s) => s.name)
  const marc = createdStudents[1]
  const sofia = createdStudents[2]
  const pau = createdStudents[3]
  const clara = createdStudents[4]

  if (marc) {
    await updateStudentProgress(marc.id, { completedStops: stopNames, routeStatus: 'completed' })
    await submitStudentQuiz(marc.id, { answers: [0, 0, 0, 0] })
  }
  if (sofia) {
    await updateStudentProgress(sofia.id, { completedStops: stopNames, routeStatus: 'completed' })
    await submitStudentQuiz(sofia.id, { answers: [0, 0, 0, 1] })
  }
  if (pau) {
    await updateStudentProgress(pau.id, { completedStops: stopNames.slice(0, 4), routeStatus: 'in_progress' })
    await submitStudentQuiz(pau.id, { answers: [0, 1, 0, 2] })
  }
  if (clara) {
    await updateStudentProgress(clara.id, { completedStops: stopNames.slice(0, 3), routeStatus: 'in_progress' })
  }

  return `docente ${DEMO.teacher.email} / ${DEMO.teacher.password}; clase ${DEMO.className} (${DEMO.classCode}); alumna lucia@alumnos.es`
}
