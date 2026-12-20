# Tipología de clientes

Siigo sigue siendo la fuente de verdad de los clientes. La tipología se **deriva** de datos que ya existen (`siigo_customers.is_internal_order_customer` y `requires_invoice`); no hay tablas ni columnas nuevas.

| Tipo | Condición | Datos |
| --- | --- | --- |
| Interno | `internal.internal_orders = true` | Flujo de pedidos internos sin cambios; siempre factura. Solo se etiqueta «Interno». |
| Regular · factura | `internal.requires_invoice = true` | Datos fiscales completos de Siigo: tipo de persona, RFC, régimen fiscal, correo, dirección formal con códigos de ciudad. |
| Sin factura | `internal.requires_invoice = false` | Solo nombre, alias (`commercial_name`), teléfono y domicilio (texto libre en `address.street`). |

Los proveedores no se clasifican (la tipología aplica solo a clientes). Código: `app/utils/customerTypology.ts`.

## Clientes sin factura en Siigo

Se crean igualmente en Siigo (los pedidos siguen re-consultando al cliente allí) con datos genéricos que el servidor deriva:

- Persona física con RFC genérico `XAXX010101000`.
- Correo sintético `xaxx010101000@sincorreo.mx`.
- Nombre → `[nombres, apellidos]` (`splitPhysicalName`); con una sola palabra el apellido es el marcador `.` (igual que el cliente «MOSTRADOR .»). La UI oculta el marcador.
- **Ciudad por omisión:** Tijuana, B.C. (`Mx|02|004`, constante `BASIC_CUSTOMER_DEFAULT_CITY`). Siigo exige códigos de ciudad aunque el domicilio sea libre; el domicilio real queda en `address.street`.

## API

`POST /api/siigo/customers` (`parseCreateCustomerRequest`, `server/utils/customer-validation.ts`):

- `billingMode: 'basic'` → `{ name, commercialName?, phone?, domicilio, confirmDuplicate? }`. Cualquier dato fiscal enviado se ignora. Es idempotente (ver «Alta básica: duplicados y límite»).
- `billingMode: 'invoice'` → payload fiscal de `createCustomerSchema` y además exige `fiscalRegime`, `email` y `address.postalCode`; fuerza `internal.requiresInvoice = true`.
- Sin `billingMode` → contrato anterior (compatibilidad).

La respuesta (POST y `PUT /api/siigo/customers/[id]`) incluye `internal` para que catálogo, pedido y detalle conozcan la tipología sin recargar.

### Alta básica: duplicados y límite

Con el RFC genérico `XAXX010101000` Siigo no rechaza duplicados, así que el alta básica los evita en el servidor (`siigo-customer-dedup.ts`, `createBasicSiigoCustomer` en `siigo-customer-sync.ts`; sin migraciones). Pasan por este camino el modo `basic` **y** el contrato anterior (sin `billingMode`) cuando el RFC es genérico (`isGenericRfc`); `confirmDuplicate` se acepta en ambos.

- Compara contra `siigo_customers` activos, `is_customer = true` (nunca proveedores), con el mismo RFC genérico y `requires_invoice = false`, por **nombre normalizado**: `normalize(…, NFD)` + quitar marcas combinantes + mayúsculas + espacios colapsados + sin el marcador `.` (misma regla en JS y en SQL).
- **Coincidencia fuerte** (mismo nombre + mismo teléfono, comparado por dígitos) → `200` con el cliente existente y `existing: true`; no se llama a Siigo. La UI avisa «Ya existía; se usó el cliente existente» y el catálogo en memoria lo mueve al inicio sin duplicarlo.
- **Coincidencia débil** (solo el nombre, o falta el teléfono) → `409` con `data: { code: 'possible_duplicate', candidates: [{ id, name, commercialName, phone }] }`. Reenviar con `confirmDuplicate: true` crea el cliente de todos modos («Crear de todos modos»).
- **Nombre sin contenido comparable** (solo marcadores `.`) → `400` antes de tomar candados.
- **Límite por usuario:** 30 altas por hora (`created_by_email` sin distinguir mayúsculas + `requires_invoice = false` + `created_at` de la última hora). Al superarlo → `429` `data.code = 'rate_limited'`. Se comprueba antes de tomar el candado del nombre, así que un usuario que ya alcanzó el tope recibe 429 incluso al repetir un cliente existente.
- **Sin colas con conexión retenida:** la comprobación y el alta corren en una transacción que retiene una conexión mientras Siigo responde (el pool de producción es `max: 3`), por lo que nada espera turno:
  - Semáforo en proceso: una sola alta básica en vuelo por instancia; la siguiente recibe `429` `data.code = 'busy'` sin abrir transacción.
  - Candados `pg_try_advisory_xact_lock(hashtextextended(clave, 0))` por usuario y por nombre; si están tomados, falla de inmediato: `429 busy` (usuario) o `409 busy` (nombre; la UI lo muestra como error, no como duplicado). Al reintentar, la alta ya terminada se devuelve como `existing: true`.
  - Transacción con tope de 60 s (Siigo expira a los 15 s) y espera de pool de 5 s.
- **Orfandad:** si Siigo ya creó el cliente y la transacción falla después (expiración `P2028`, conexión perdida, fallo del `COMMIT`), la respuesta es el mismo `500` de conciliación pendiente (`data: { siigoCustomerId, synchronization: 'pending' }`: «No repitas la operación»). Un fallo anterior al POST no usa ese mensaje.
- `billingMode: 'invoice'` rechaza con `400` «Para requerir factura faltan datos fiscales: …» si el RFC es genérico o el correo es sintético (`missingInvoiceFiscalData`, el mismo criterio que PUT/PATCH).

**Residual aceptado (seguimiento, requiere migración):** el candado vive solo mientras dura la transacción y cada instancia de Vercel tiene su propio semáforo, así que con varias instancias pueden coincidir altas distintas (el dedup las detecta si la primera ya confirmó). La solución estructural es una tabla de reservas de claves (`usuario`/`nombre normalizado`) con restricción única, más índices sobre el nombre normalizado y `(created_by_email, created_at)`; no se incluyó por requerir migración.

## Activar «Requiere factura» en un cliente sin factura

En el detalle, si faltan datos fiscales (`missingInvoiceFiscalFields`: RFC real, régimen, correo real, código postal y los de `missingSiigoCustomerFields`), el interruptor abre `CustomerEditForm` con `activate-invoice`. Un solo `PUT /api/siigo/customers/[id]` actualiza el contacto en Siigo y guarda `requires_invoice = true` en PostgreSQL. Si el cliente ya tiene todos los datos, el interruptor usa `PATCH …/invoice-requirement` como antes.

Limitación: Siigo no permite cambiar el tipo de persona de un cliente existente, así que un cliente sin factura (persona física) no puede convertirse en persona moral; en ese caso se crea uno nuevo con factura.
