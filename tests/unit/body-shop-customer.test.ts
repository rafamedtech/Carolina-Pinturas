import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SiigoCustomer } from '../../app/types/siigo'
import { usePrisma } from '../../server/utils/prisma'
import { getSiigoOrderCustomer } from '../../server/utils/siigo-order-customer'
import { withLocalCustomerInternals } from '../../server/utils/siigo-customer-repository'
import { BODY_SHOP_CUSTOMER_MISSING, getBodyShopCustomer } from '../../server/utils/body-shop-customer'

vi.mock('../../server/utils/prisma', () => ({ usePrisma: vi.fn() }))
vi.mock('../../server/utils/siigo-order-customer', () => ({ getSiigoOrderCustomer: vi.fn() }))
vi.mock('../../server/utils/siigo-customer-repository', () => ({ withLocalCustomerInternals: vi.fn() }))

const customerId = '1f0c3d1e-5f43-4f43-9d6f-2a8a0c1b7e10'
const siigoCustomer = { id: customerId, name: ['CARROCERIA CVR'] } as SiigoCustomer

describe('cliente de Carrocería para pedidos', () => {
  const findFirst = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(usePrisma).mockReturnValue({
      siigoCustomer: { findFirst }
    } as unknown as ReturnType<typeof usePrisma>)
  })

  it('busca el cliente marcado como Carrocería y consulta solo su detalle en Siigo', async () => {
    const merged = { ...siigoCustomer, internal: { cvr_workshop: 'carroceria' } } as SiigoCustomer
    findFirst.mockResolvedValue({ id: customerId })
    vi.mocked(getSiigoOrderCustomer).mockResolvedValue(siigoCustomer)
    vi.mocked(withLocalCustomerInternals).mockResolvedValue([merged])

    await expect(getBodyShopCustomer()).resolves.toBe(merged)
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        cvrWorkshopSlug: 'carroceria',
        isInternalOrderCustomer: true,
        OR: [{ active: true }, { active: null }]
      },
      select: { id: true }
    })
    expect(getSiigoOrderCustomer).toHaveBeenCalledExactlyOnceWith(customerId)
    expect(withLocalCustomerInternals).toHaveBeenCalledWith([siigoCustomer])
  })

  it('responde 422 si ningún cliente está configurado como Carrocería', async () => {
    findFirst.mockResolvedValue(null)

    await expect(getBodyShopCustomer()).rejects.toMatchObject({
      statusCode: 422,
      statusMessage: BODY_SHOP_CUSTOMER_MISSING
    })
    expect(getSiigoOrderCustomer).not.toHaveBeenCalled()
  })
})
