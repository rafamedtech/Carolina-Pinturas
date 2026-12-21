import { describe, expect, it } from 'vitest'
import { apiErrorMessage } from '../../app/utils/apiError'

describe('apiErrorMessage', () => {
  it('devuelve undefined sin error', () => {
    expect(apiErrorMessage(undefined)).toBeUndefined()
  })

  it('ignora un data que no es objeto', () => {
    expect(apiErrorMessage({ data: 'Fallo del servidor' })).toBeUndefined()
  })

  it('ignora un statusMessage que no es texto', () => {
    expect(apiErrorMessage({ data: { statusMessage: 404 } })).toBeUndefined()
  })

  it('lee el statusMessage del cuerpo del error', () => {
    expect(apiErrorMessage({ data: { statusMessage: 'El pedido no existe.' } })).toBe('El pedido no existe.')
  })
})
