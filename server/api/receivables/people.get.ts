import { requireRole } from '../../utils/auth'
import { listReceivablePeople } from '../../utils/receivables'

/** Usuarios que pueden autorizar un crédito o seguir su cobro. */
export default eventHandler(async (event) => {
  const user = await requireRole(event, ['admin'])
  // requireRole deja leer a consulta; el listado de personal solo sirve para editar créditos.
  if (user.role !== 'admin') throw createError({ statusCode: 403, statusMessage: 'Solo un administrador puede ver este listado.' })
  return { results: await listReceivablePeople() }
})
