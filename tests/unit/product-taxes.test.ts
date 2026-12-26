import { describe, expect, it } from 'vitest'
import { missingTaxPercentageMessage, productTaxPercentages } from '../../shared/utils/productTaxes'

describe('porcentajes de impuestos del producto', () => {
  it('devuelve los porcentajes, incluido 0', () => {
    expect(productTaxPercentages([{ percentage: 16 }, { percentage: 0 }, { percentage: '8' }])).toEqual([16, 0, 8])
  })

  it.each([[undefined], [null], [[]]])('sin impuestos (%j) devuelve una lista vacía', (taxes) => {
    expect(productTaxPercentages(taxes)).toEqual([])
  })

  it.each([undefined, null, '', ' ', 'IVA', Number.NaN, Number.POSITIVE_INFINITY])('devuelve null si un porcentaje es %j', (percentage) => {
    expect(productTaxPercentages([{ percentage: 16 }, { percentage }])).toBeNull()
  })

  it('nombra el producto en el motivo', () => {
    expect(missingTaxPercentageMessage('PIN1', 'guardar el pedido'))
      .toBe('El producto PIN1 tiene un impuesto sin porcentaje. Actualiza el producto desde Siigo antes de guardar el pedido.')
  })
})
