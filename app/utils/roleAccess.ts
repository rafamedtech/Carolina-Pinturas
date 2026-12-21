import type { UserRole } from '~/types/siigo'

export const ORDER_ENTRY_ROLES = [
  'admin',
  'mostrador',
  'vendedor',
  'repartidor'
] as const satisfies readonly UserRole[]

export const ORDER_LOGISTICS_ROLES = [
  'admin',
  'mostrador',
  'vendedor'
] as const satisfies readonly UserRole[]

/**
 * Gastos internos (autoconsumo): registrar y anular mueve existencias, así que solo lo hacen
 * los roles que operan inventario. Vendedor solo los consulta.
 */
export const INTERNAL_EXPENSE_WRITE_ROLES = [
  'admin',
  'mostrador'
] as const satisfies readonly UserRole[]

export function canWriteInternalExpenses(role: UserRole | undefined) {
  return INTERNAL_EXPENSE_WRITE_ROLES.includes(role as typeof INTERNAL_EXPENSE_WRITE_ROLES[number])
}

/** Roles que consultan compras y registran recepciones (CVR-02). */
export const PURCHASE_RECEIPT_ROLES = [
  'admin',
  'mostrador'
] as const satisfies readonly UserRole[]

export const OPERATIONAL_ROLES = [
  ...ORDER_ENTRY_ROLES,
  'igualaciones'
] as const satisfies readonly UserRole[]

const REPARTIDOR_STATUS_KEYS = ['en_espera', 'en_camino', 'entregado'] as const
const IGUALACIONES_STATUS_KEYS = ['confirmado', 'surtido', 'en_espera'] as const
const MOSTRADOR_CREATE_STATUS_KEYS = ['borrador', 'confirmado'] as const
const SALES_CREATE_STATUS_KEYS = ['borrador', 'ingresado'] as const

export function canCreateOrders(role: UserRole) {
  return ORDER_ENTRY_ROLES.includes(role as typeof ORDER_ENTRY_ROLES[number])
}

export function creatableOrderStatusKeys(role: UserRole): readonly string[] | null {
  if (role === 'admin') return null
  if (role === 'mostrador') return MOSTRADOR_CREATE_STATUS_KEYS
  if (role === 'vendedor' || role === 'repartidor') return SALES_CREATE_STATUS_KEYS
  return []
}

export function canCreateOrderWithStatus(role: UserRole, statusKey: string) {
  const allowedStatusKeys = creatableOrderStatusKeys(role)
  return allowedStatusKeys === null || allowedStatusKeys.includes(statusKey)
}

export function submittedOrderStatusKey(role: UserRole, selectedStatusKey: string) {
  if (role === 'mostrador') return 'confirmado'
  if (role === 'vendedor' || role === 'repartidor') return 'ingresado'
  return selectedStatusKey
}

export function canManageOrderLogistics(role: UserRole) {
  return ORDER_LOGISTICS_ROLES.includes(role as typeof ORDER_LOGISTICS_ROLES[number])
}

/** Pestaña «Internos» de ventas (`/pedidos-internos`): consulta de pedidos de clientes internos. */
export const INTERNAL_ORDER_VIEW_ROLES = [
  'admin',
  'consulta',
  'mostrador'
] as const satisfies readonly UserRole[]

export function canViewInternalOrders(role: UserRole | undefined) {
  return INTERNAL_ORDER_VIEW_ROLES.includes(role as typeof INTERNAL_ORDER_VIEW_ROLES[number])
}

/** Opción «Pedido interno» del menú Nuevo (cliente interno o Carrocería con orden de trabajo). */
export const INTERNAL_ORDER_CREATE_ROLES = [
  'admin',
  'mostrador'
] as const satisfies readonly UserRole[]

/**
 * Quitar o cambiar la orden de trabajo ya vinculada de un pedido de Carrocería: solo admin, en
 * cualquier estado (cotización incluida). Vincular una OT cuando no hay vínculo sigue abierto a
 * `CVR_SERVICE_ORDER_LINK_ROLES`.
 */
export function canChangeLinkedCvrServiceOrder(role: UserRole | undefined) {
  return role === 'admin'
}

export function canCreateInternalOrders(role: UserRole | undefined) {
  return INTERNAL_ORDER_CREATE_ROLES.includes(role as typeof INTERNAL_ORDER_CREATE_ROLES[number])
}

/** CVR-21: quién busca y vincula órdenes de Carrocería de CVR en pedidos internos. */
export const CVR_SERVICE_ORDER_LINK_ROLES = ORDER_LOGISTICS_ROLES

export function canLinkCvrServiceOrder(role: UserRole) {
  return CVR_SERVICE_ORDER_LINK_ROLES.includes(role as typeof CVR_SERVICE_ORDER_LINK_ROLES[number])
}

/**
 * Roles que vinculan una orden de CVR en un pedido ya entregado. Mostrador incluido: los pedidos
 * surtidos por ventanilla (repartidor «Mostrador») se crean entregados.
 */
export const CVR_SERVICE_ORDER_DELIVERED_LINK_ROLES = [
  'admin',
  'mostrador'
] as const satisfies readonly UserRole[]

export function canLinkCvrServiceOrderOnDelivered(role: UserRole) {
  return CVR_SERVICE_ORDER_DELIVERED_LINK_ROLES.includes(role as typeof CVR_SERVICE_ORDER_DELIVERED_LINK_ROLES[number])
}

export function canEditOrderRemision(role: UserRole) {
  return role !== 'igualaciones' && role !== 'consulta'
}

export function editableOrderStatusKeys(role: UserRole): readonly string[] | null {
  if (role === 'consulta') return []
  if (role === 'repartidor') return REPARTIDOR_STATUS_KEYS
  if (role === 'igualaciones') return IGUALACIONES_STATUS_KEYS
  return null
}

export function homePathForRole(role: UserRole) {
  if (role === 'igualaciones') return '/igualaciones'
  if (role === 'repartidor') return '/ventas'
  return '/'
}

export function canAccessAppPath(role: UserRole, path: string) {
  if (role === 'consulta') {
    return !(/^\/configuracion(?:\/|$)/.test(path) || /\/(nuevo(?:-pedido)?|nueva(?:-cotizacion)?|editar)(?:\/|$)/.test(path))
  }
  if (path === '/cobranza' || path.startsWith('/cobranza/')) return canManageReceivables(role)
  if (path === '/compras' || path.startsWith('/compras/')) {
    const receiptPath = path === '/compras' || /^\/compras\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(path)
    return receiptPath ? canReceivePurchases(role) : canManagePurchases(role)
  }
  if (role === 'igualaciones') {
    const isOrderDetail = /^\/ventas\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(path)
    return path === '/igualaciones' || isOrderDetail
  }

  if (role === 'repartidor') {
    return path === '/ventas' || path.startsWith('/ventas/')
  }

  return true
}

export function isPublicAppPath(path: string) {
  return path === '/lista-precios' || path === '/login' || path === '/recuperar-contrasena'
}

export function sessionRedirect(path: string, role: UserRole | undefined, disabled: boolean) {
  if (path === '/lista-precios') return
  if (isPublicAppPath(path)) return role ? homePathForRole(role) : undefined
  if (!role) return disabled ? '/login?reason=disabled' : '/login'
  if (!canAccessAppPath(role, path)) return homePathForRole(role)

  const settingsPath = path === '/configuracion' || path.startsWith('/configuracion/')
  const reportsPath = path === '/reportes' || path.startsWith('/reportes/')
  const internalOrdersPath = path === '/pedidos-internos' || path.startsWith('/pedidos-internos/')

  if (role !== 'admin' && (settingsPath || (role !== 'consulta' && reportsPath))) {
    return '/'
  }
  if (internalOrdersPath && !canViewInternalOrders(role)) return '/'
}

export const PRODUCT_MANAGEMENT_ROLES = ['admin'] as const satisfies readonly UserRole[]

export function canManageProducts(role: UserRole | undefined) {
  return role === 'admin'
}

export function canWriteData(role: UserRole | undefined) {
  return Boolean(role && role !== 'consulta')
}

export const USER_ROLE_OPTIONS = [
  { value: 'consulta', label: 'Solo consulta', description: 'Puede consultar la información de todos los módulos. No puede agregar, modificar ni eliminar registros.' },
  { value: 'mostrador', label: 'Mostrador', description: 'Gestiona pedidos, cobros, clientes, gastos, operaciones de inventario y recepciones de compra.' },
  { value: 'vendedor', label: 'Vendedor', description: 'Gestiona pedidos, cobros, clientes y gastos operativos. Consulta inventario y gastos internos.' },
  { value: 'repartidor', label: 'Repartidor', description: 'Accede a pedidos y actualiza las entregas asignadas.' },
  { value: 'igualaciones', label: 'Igualaciones', description: 'Consulta la cola de igualaciones y actualiza su preparación.' }
] as const

export function canReadAllData(role: UserRole | undefined) {
  return role === 'admin' || role === 'consulta'
}

/** Crear, editar, confirmar o cancelar compras; facturas y abonos a proveedor. */
export function canManagePurchases(role: UserRole | undefined) {
  return role === 'admin'
}

/** Consultar compras y registrar recepciones. Anular una recepción es de admin. */
export function canReceivePurchases(role: UserRole | undefined) {
  return PURCHASE_RECEIPT_ROLES.includes(role as typeof PURCHASE_RECEIPT_ROLES[number])
}

/** Costos, facturas, saldos y abonos de compra. Mostrador recibe sin ver importes. */
export function canViewPurchaseFinancials(role: UserRole | undefined) {
  return canReadAllData(role)
}

/**
 * Dejar de requerir factura a un cliente que hoy factura lo vuelve editable desde
 * Pinturas (y su domicilio se recorta a 20 caracteres), así que solo lo hace un
 * administrador. Activar la bandera sigue abierto a los roles de captura.
 */
export function canClearInvoiceRequirement(role: UserRole | undefined) {
  return role === 'admin'
}

/** Crédito y cobranza (CVR-08.1): registrar créditos, cobros de varios pedidos y anulaciones. Consulta solo lee. */
export function canManageReceivables(role: UserRole | undefined) {
  return role === 'admin'
}
