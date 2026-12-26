type ProductTax = { percentage?: unknown }

function taxPercentage(value: unknown): number | null {
  // `Number(null)` y `Number('')` dan 0: sin este filtro, un porcentaje ausente parecería IVA 0 %.
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null
  const percentage = Number(value)
  return Number.isFinite(percentage) ? percentage : null
}

/**
 * Porcentajes de los impuestos de un producto, o `null` si alguno no trae un
 * número. Sin impuestos devuelve `[]`; 0 es un porcentaje válido.
 */
export function productTaxPercentages(taxes: readonly ProductTax[] | null | undefined): number[] | null {
  const percentages: number[] = []
  for (const tax of taxes ?? []) {
    const percentage = taxPercentage(tax.percentage)
    if (percentage === null) return null
    percentages.push(percentage)
  }
  return percentages
}

/** Motivo que ven el editor y las respuestas 422 cuando `productTaxPercentages` devuelve `null`. */
export function missingTaxPercentageMessage(code: string | null | undefined, action: 'guardar el pedido' | 'facturar') {
  return `El producto ${code || 'sin código'} tiene un impuesto sin porcentaje. Actualiza el producto desde Siigo antes de ${action}.`
}
