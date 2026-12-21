// Siigo Nube (API México) solo conserva 20 caracteres en `address.street`.
// Sonda real del 2026-12-20 (scripts/probe-siigo-customer-street.mjs, ver
// docs/clientes-tipologia.md § «Límite de la calle»): un PUT con `street` de
// 21, 40, 100 o 256 caracteres responde 400 `length_max`, y `address.address`
// se acepta pero Siigo lo descarta (ni se guarda ni se devuelve). Por eso la
// calle se abrevia a este límite antes de enviarla.
export const SIIGO_UPDATE_STREET_MAX_LENGTH = 20

export function siigoStreetForPublicApi(street: string) {
  const normalized = street
    .trim()
    .replace(/\bBOULEVARD\s*\(BLVD\.?\)/giu, 'BLVD')
    .replace(/\bBOULEVARD\b/giu, 'BLVD')
    .replace(/\bAVENIDA\b/giu, 'AV')
    .replace(/\bCARRETERA\b/giu, 'CARR')
    .replace(/\bCALZADA\b/giu, 'CALZ')
    .replace(/\s+/g, ' ')

  if (normalized.length <= SIIGO_UPDATE_STREET_MAX_LENGTH) return normalized

  const words = normalized.split(' ').filter(word => !/^\p{L}\.$/u.test(word))
  const compact = words.join(' ')
  if (compact.length <= SIIGO_UPDATE_STREET_MAX_LENGTH) return compact

  if (words.length > 2) {
    const abbreviatedMiddle = [
      words[0]!,
      ...words.slice(1, -1).map(word => word.length > 4 ? `${word.slice(0, 3)}.` : word),
      words.at(-1)!
    ].join(' ')
    if (abbreviatedMiddle.length <= SIIGO_UPDATE_STREET_MAX_LENGTH) {
      return abbreviatedMiddle
    }
  }

  // Conserva el tipo de vía y el apellido/final del nombre cuando no caben
  // todas las palabras. Es más informativo que cortar ciegamente a 20.
  if (words.length > 1) {
    const first = words[0]!
    const tail: string[] = []
    for (let index = words.length - 1; index > 0; index--) {
      const candidate = [first, words[index], ...tail].join(' ')
      if (candidate.length > SIIGO_UPDATE_STREET_MAX_LENGTH) break
      tail.unshift(words[index]!)
    }
    if (tail.length) return [first, ...tail].join(' ')
  }

  return compact.slice(0, SIIGO_UPDATE_STREET_MAX_LENGTH).trimEnd()
}

/**
 * Texto que Siigo Nube guardará para `address.street` cuando el domicilio
 * escrito supera el límite; `null` si cabe tal cual. Sirve para avisar en el
 * formulario antes de guardar.
 */
export function siigoStreetShortening(street: string) {
  const typed = street.trim().replace(/\s+/g, ' ')
  if (typed.length <= SIIGO_UPDATE_STREET_MAX_LENGTH) return null

  return { typed, saved: siigoStreetForPublicApi(typed) }
}
