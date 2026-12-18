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

- `billingMode: 'basic'` → `{ name, commercialName?, phone?, domicilio }`. Cualquier dato fiscal enviado se ignora.
- `billingMode: 'invoice'` → payload fiscal de `createCustomerSchema` y además exige `fiscalRegime`, `email` y `address.postalCode`; fuerza `internal.requiresInvoice = true`.
- Sin `billingMode` → contrato anterior (compatibilidad).

La respuesta (POST y `PUT /api/siigo/customers/[id]`) incluye `internal` para que catálogo, pedido y detalle conozcan la tipología sin recargar.

## Activar «Requiere factura» en un cliente sin factura

En el detalle, si faltan datos fiscales (`missingInvoiceFiscalFields`: RFC real, régimen, correo real, código postal y los de `missingSiigoCustomerFields`), el interruptor abre `CustomerEditForm` con `activate-invoice`. Un solo `PUT /api/siigo/customers/[id]` actualiza el contacto en Siigo y guarda `requires_invoice = true` en PostgreSQL. Si el cliente ya tiene todos los datos, el interruptor usa `PATCH …/invoice-requirement` como antes.

Limitación: Siigo no permite cambiar el tipo de persona de un cliente existente, así que un cliente sin factura (persona física) no puede convertirse en persona moral; en ese caso se crea uno nuevo con factura.
