import { describe, expect, it } from 'vitest'
import { canChooseOrderWarehouse, resolveOrderWarehouse } from '../../server/utils/order-warehouse'

const DEFAULT = 'default-warehouse'
const OTHER = 'other-warehouse'

describe('resolveOrderWarehouse', () => {
  it('solo administración elige el almacén', () => {
    expect(canChooseOrderWarehouse('admin')).toBe(true)
    for (const role of ['mostrador', 'vendedor', 'repartidor', 'igualaciones', 'consulta'] as const) expect(canChooseOrderWarehouse(role)).toBe(false)
  })

  it('al crear, otros roles siempre usan el de omisión aunque envíen otro', () => {
    for (const role of ['mostrador', 'vendedor', 'repartidor'] as const) {
      expect(resolveOrderWarehouse({ role, requested: OTHER, current: undefined, defaultId: DEFAULT })).toBe(DEFAULT)
      expect(resolveOrderWarehouse({ role, requested: null, current: undefined, defaultId: DEFAULT })).toBe(DEFAULT)
    }
  })

  it('al crear, administración usa su elección o el de omisión', () => {
    expect(resolveOrderWarehouse({ role: 'admin', requested: OTHER, current: undefined, defaultId: DEFAULT })).toBe(OTHER)
    expect(resolveOrderWarehouse({ role: 'admin', requested: null, current: undefined, defaultId: DEFAULT })).toBe(DEFAULT)
    expect(resolveOrderWarehouse({ role: 'admin', requested: undefined, current: undefined, defaultId: null })).toBeNull()
  })

  it('al editar, otros roles conservan el almacén; un pedido sin almacén toma el de omisión', () => {
    expect(resolveOrderWarehouse({ role: 'vendedor', requested: DEFAULT, current: OTHER, defaultId: DEFAULT })).toBeUndefined()
    expect(resolveOrderWarehouse({ role: 'vendedor', requested: OTHER, current: null, defaultId: DEFAULT })).toBe(DEFAULT)
    expect(resolveOrderWarehouse({ role: 'vendedor', requested: OTHER, current: null, defaultId: null })).toBeUndefined()
  })

  it('al editar, administración cambia el almacén o lo conserva', () => {
    expect(resolveOrderWarehouse({ role: 'admin', requested: OTHER, current: DEFAULT, defaultId: DEFAULT })).toBe(OTHER)
    expect(resolveOrderWarehouse({ role: 'admin', requested: OTHER, current: OTHER, defaultId: DEFAULT })).toBeUndefined()
    expect(resolveOrderWarehouse({ role: 'admin', requested: null, current: OTHER, defaultId: DEFAULT })).toBeUndefined()
    expect(resolveOrderWarehouse({ role: 'admin', requested: null, current: null, defaultId: DEFAULT })).toBe(DEFAULT)
  })
})
