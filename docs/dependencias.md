# Dependencias de marco

Versiones objetivo: **nuxt `^4.7.1`** y **@nuxt/ui `^4.13.3`** (antes `^4.4.8` y `^4.9.0`).
`@rafamedtech/nuxt-shared` sigue en `0.13.0`: sus `peerDependencies` ya admiten estas versiones.

## Cambios que afectan a este repo

### Nuxt 4.7: tipo del error de `useFetch` / `useAsyncData`

El error por defecto pasó de `FetchError<any>` a `NuxtError<unknown>`, así que `error.value.data`
queda como `unknown` y `error.value?.data?.statusMessage` deja de compilar. En tiempo de ejecución
no cambia nada: Nuxt sigue envolviendo el `FetchError` con `createError`, que conserva el cuerpo
de la respuesta en `data`.

Usa `apiErrorMessage(error)` (`app/utils/apiError.ts`) para leer el `statusMessage` de una ruta de
la API en lugar de acceder a `error.data` directamente. Delega en `readApiErrorMessage` de
`@rafamedtech/nuxt-shared/utils`.

### Saltos mayores transitivos

La subida trae dos versiones mayores que no se declaran directamente:

- `@unhead/vue` 2.1.15 → 3.5.5 (cabecera: `useHead`, `titleTemplate` en `app/app.vue`, el
  `<style>` de `@page` en `app/pages/ventas/[id]/ticket.vue`). **Los tests no cubren la
  cabecera**; verifícala a mano en local tras cada subida.
- `@floating-ui/vue` 1.1.11 → 2.0.2 (posicionamiento de popovers, menús y selectores de @nuxt/ui).

### Nuxt 4.7: `$fetch` se auto-importa desde `#build/fetch`

El código de la app ya no lee `globalThis.$fetch`; recibe `$fetch` como import de `#build/fetch`.
Consecuencias en pruebas:

- Reasignar `globalThis.$fetch` o usar `vi.stubGlobal('$fetch', …)` en `tests/nuxt` ya no
  intercepta las llamadas de componentes y composables. Los archivos que lo necesitan declaran
  `mockNuxtImport('$fetch', …)` delegando en `globalThis.$fetch` (ver
  `tests/nuxt/product-management.test.ts`). Para pruebas nuevas, prefiere `registerEndpoint`.
- Las pruebas de servidor en entorno `node` requieren `@nuxt/test-utils >= 4.5`: con 4.0.3 el
  import de `$fetch` resuelve a la variante cliente y falla con `window is not defined`.
- Al subir `@nuxt/test-utils`, actualiza también `setups.@nuxt/test-utils` en `.nuxtrc` con la
  misma versión.

### `h3` explícito en `devDependencies`

Las pruebas importan `createError`, `defineEventHandler`, `readBody`… desde `h3`. Con nuxt 4.7 el
paquete `h3` que pnpm eleva pasó a la 2.x, mientras Nitro (y `registerEndpoint`) siguen en h3 1.x.
`h3 ^1.15.11` queda declarado en `devDependencies` para que pruebas y servidor usen la misma
versión. Al migrar a Nitro 3 / h3 2, actualiza ambos a la vez.

### @nuxt/ui 4.13: estado deshabilitado de `UInputNumber`

Los botones de incremento/decremento reciben `disabled` en el siguiente ciclo de render tras
alcanzar `min`/`max`. Las pruebas deben esperar un `nextTick` antes de comprobarlo.

### Lockfile

`pnpm dedupe` fue necesario tras la subida: sin él quedaban dos instancias de `vue-router` (una
por variante de peers) y los componentes montados con `mountSuspended` fallaban al inyectar el
router. El dedupe también movió `vue` a 3.5.48, `tailwindcss` a 4.3.5 y `@vueuse/core` a 14.4.0
dentro de los rangos ya declarados.

## Vulnerabilidades residuales

`pnpm audit --prod`: antes 82 high / 9 critical; después de esta subida 49 high / 7 critical.
Clasificación de la revisión de seguridad:

- **Críticos (7)**: `@nuxt/devtools`, `simple-git`, `@simple-git/argv-parser`, `cross-spawn`,
  `shell-quote`, `tar` y `maplibre-gl`. Son de build o devtools y ninguno aparece en
  `.output/server` (de esa lista de módulos de build, allí solo llega `tailwindcss`).
- **`zod` 4.4.3 (ALTO, corregido en ≥ 4.6.6)**: **está en `.output/server` y es alcanzable**.
  Pendiente del PR B, con prioridad.
- **`dompurify` 3.4.11 (ALTO, corregido en ≥ 3.5.0)**: está en `.output/server`, pero el código de
  la app no lo alcanza: llega vía `jspdf`, que la app usa solo con `text`/`addImage` y con import
  dinámico en el cliente.
- **`@unovis/*`**: declarado en `package.json` pero sin uso en `app/` ni en la capa. Candidato a
  eliminar en el PR B (arrastra `maplibre-gl`).

## Avisos de peers conocidos

`pnpm peers check` informa `@tiptap/*` (ya existía antes: `@nuxt/ui` fija 3.24 y algunas
extensiones piden 3.27; la app no usa el editor), `vite-plugin-inspect` / `vite-dev-rpc` (piden
vite ≤ 7; solo devtools) y `oxc-parser` para `unctx`. Ninguno afecta al build de producción.
