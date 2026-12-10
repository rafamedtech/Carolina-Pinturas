import { describe, expect, it } from 'vitest'
import { createOrderSchema, updateOrderSchema } from '../../server/utils/order-validation'
import { canCreateInternalOrders, canUnlinkCvrServiceOrder, canViewInternalOrders, sessionRedirect } from '../../app/utils/roleAccess'

// Pedidos internos: pestaña «Internos» para mostrador y opción «Pedido interno» del menú Nuevo.

describe('acceso a pedidos internos', () => {
  it('admin, consulta y mostrador ven la pestaña Internos; el resto no', () => {
    expect(['admin', 'consulta', 'mostrador'].every(role => canViewInternalOrders(role as never))).toBe(true)
    expect(['vendedor', 'repartidor', 'igualaciones'].some(role => canViewInternalOrders(role as never))).toBe(false)
    expect(canViewInternalOrders(undefined)).toBe(false)
  })

  it('solo admin y mostrador crean pedidos internos', () => {
    expect(canCreateInternalOrders('admin')).toBe(true)
    expect(canCreateInternalOrders('mostrador')).toBe(true)
    expect(['consulta', 'vendedor', 'repartidor', 'igualaciones'].some(role => canCreateInternalOrders(role as never))).toBe(false)
  })

  it('/pedidos-internos abre para mostrador y redirige a vendedor', () => {
    expect(sessionRedirect('/pedidos-internos', 'mostrador', false)).toBeUndefined()
    expect(sessionRedirect('/pedidos-internos', 'consulta', false)).toBeUndefined()
    expect(sessionRedirect('/pedidos-internos', 'vendedor', false)).toBe('/')
    // Reportes y configuración siguen igual para mostrador.
    expect(sessionRedirect('/reportes', 'mostrador', false)).toBe('/')
    expect(sessionRedirect('/configuracion', 'mostrador', false)).toBe('/')
  })
})

describe('validación del pedido con orden de CVR', () => {
  const base = {
    customerId: '6a0f5f2c-1d3e-4b7a-9c8d-2e4f6a8b0c1d',
    repartidorId: '7b1f5f2c-1d3e-4b7a-9c8d-2e4f6a8b0c1d',
    statusKey: 'confirmado',
    orderDate: '2026-12-10',
    lines: [{ productId: '8c2f5f2c-1d3e-4b7a-9c8d-2e4f6a8b0c1d', quantity: 1 }]
  }
  const cvrServiceOrderId = '3f2b6c1e-8a4d-4f7e-9b2a-1c5d7e9f0a12'

  it('acepta la orden al crear y rechaza un id inválido', () => {
    expect(createOrderSchema.safeParse({ ...base, cvrServiceOrderId }).success).toBe(true)
    expect(createOrderSchema.safeParse({ ...base, cvrServiceOrderId: 'CAR-1' }).success).toBe(false)
  })

  it('una cotización no lleva orden de CVR', () => {
    expect(createOrderSchema.safeParse({ ...base, statusKey: 'borrador', cvrServiceOrderId }).success).toBe(false)
  })

  it('editar el pedido no acepta el vínculo (se cambia desde el detalle)', () => {
    const { statusKey: _statusKey, ...fields } = base
    const parsed = updateOrderSchema.parse({ ...fields, version: 1, cvrServiceOrderId })
    expect(parsed).not.toHaveProperty('cvrServiceOrderId')
  })
})

describe('quitar la orden de trabajo', () => {
  it('en cotización cualquiera; en pedido solo admin', () => {
    expect(canUnlinkCvrServiceOrder('vendedor', 'borrador')).toBe(true)
    expect(canUnlinkCvrServiceOrder('admin', 'entregado')).toBe(true)
    expect(canUnlinkCvrServiceOrder('mostrador', 'confirmado')).toBe(false)
    expect(canUnlinkCvrServiceOrder(undefined, 'ingresado')).toBe(false)
  })
})
