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

## Vulnerabilidades (`pnpm audit --prod`)

| Momento | low | moderate | high | critical |
| --- | --- | --- | --- | --- |
| Antes de la subida de marco | — | — | 82 | 9 |
| Tras nuxt 4.7 / @nuxt/ui 4.13 (PR A) | 17 | 41 | 49 | 7 |
| Tras overrides y limpieza (PR B) | 3 | 21 | 1 | 0 |

Ningún paquete con hallazgos (de cualquier severidad) queda en `.output/server/node_modules`.

### Cambios del PR B

- **`@unovis/ts` y `@unovis/vue` eliminados** de `package.json`: sin imports en `app/`, `server/`,
  `shared/` ni en la capa. Con ellos sale `maplibre-gl` (crítico) del lockfile, y su entrada en
  `allowBuilds`.
- **`zod` `^4.6.7`** como dependencia directa (antes `^4.4.3`, ALTO y alcanzable en el servidor). Es
  la única instancia del lockfile, también para @nuxt/ui y la capa; no necesita override.

### Overrides aplicados (`pnpm-workspace.yaml`)

Cada uno se probó por separado con `pnpm install`, `pnpm test` y `pnpm build`.

| Override | Llega por | Motivo |
| --- | --- | --- |
| `dompurify: ^3.5.0` | `jspdf`, `html2pdf.js` | ALTO; está en `.output/server` (no alcanzable) |
| `tar: ^8.0.2` | `@vercel/nft` → `@mapbox/node-pre-gyp` (build) | crítico + altos. Salto mayor: tar 8 pide Node ≥ 22 (CI usa 22) y conserva la API CJS que usa node-pre-gyp; nft solo usa su `find` |
| `'@nuxt/devtools': ^3.4.4` | `nuxt` → `@nuxt/devtools-onboard` (dev) | crítico. Con el override, DevTools **ya no se instala**: desaparece del lockfile junto con `simple-git`, `@simple-git/argv-parser`, `shell-quote` y `launch-editor`. `nuxt.config.ts` mantiene `devtools.enabled: true`, pero en `nuxt dev` pasa a ser opcional y pide confirmación para instalarlo. Si se quiere en local, instálalo como `devDependency` |
| `cross-spawn: ^7.1.1` | `eslint`, `execa`, `@prisma/dev` (dev/build) | crítico; mismo mayor |
| `node-forge: ^1.4.1` | `nitropack` → `listhen` (dev server) | ALTO; mismo mayor |
| `mysql2: ^3.22.0` | `db0` vía `unstorage`/`nitropack` (no se usa MySQL) | ALTO; mismo mayor |
| `fast-uri: ^3.1.7` | `prisma` → `ajv` (CLI) | ALTO; mismo mayor |
| `effect: ^3.22.1` | `@prisma/config` (CLI, fija 3.20.0 exacto) | ALTO; mismo mayor |
| `deepmerge-ts: ^8.0.0` | `@prisma/config` (CLI, fija 7.1.5 exacto) | ALTO. Salto mayor: solo lo usa `c12` para fusionar la configuración; `prisma generate` y `prisma validate` funcionan |
| `prosemirror-view: ^1.42.3`, `prosemirror-model: ^1.25.13`, `prosemirror-transform: ^1.13.0` | `@nuxt/ui` → `@tiptap/pm` | ALTO en `prosemirror-view`. Los dos overrides adicionales dejan una sola versión de `prosemirror-model` y `prosemirror-transform` en todo el editor (sin ellos, `prosemirror-view` 1.44 y `prosemirror-state`/`-tables`/`-schema-list` usaban copias distintas) |

`package.json` declara `engines.node: ">=22"` porque `tar` 8 lo exige (CI usa Node 22; Vercel y local, 24.x).

Al subir `prisma`, `nuxt` o `@nuxt/ui`, revisa si el padre ya trae la versión corregida y retira el
override correspondiente.

### Overrides probados y retirados

- **`ws: ^8.23.0`**: tras subir `@nuxt/devtools` el lockfile ya resuelve `ws` 8.23.4; el override no
  cambiaba nada.
- **`simple-git`, `shell-quote`**: innecesarios; desaparecen con `@nuxt/devtools` 3.4.

### Residual

- **`@tiptap/core` 3.24.0 (ALTO, corregido en ≥ 3.30.5)**: @nuxt/ui 4.13 declara los 17 paquetes
  `@tiptap/*` como dependencias y también como peers `^3`, y pnpm conserva en el lockfile las
  versiones 3.24 auto-instaladas (`pnpm update --depth Infinity "@tiptap/*"` no las mueve). Forzar
  solo `@tiptap/core` mezclaría versiones del editor. **No alcanzable**: la app no usa `UEditor` ni
  ningún `@tiptap/*`, y no aparece en `.output/server` ni en `.output/public/_nuxt`. Se resolverá al
  refrescar los peers de @nuxt/ui.

Fuera de `--prod` (solo desarrollo y pruebas) quedan altos en `brace-expansion` 2.1.0
(`@vue/test-utils` → `js-beautify` → `minimatch`), `js-yaml` 4.1.1 (`@nuxt/eslint` →
`eslint-typegen`) y `happy-dom` 20.10.6 (`@nuxt/test-utils`). Quedan fuera de este cambio, cuya
meta es `--prod`. Hay corrección dentro del mismo mayor (`brace-expansion` 2.1.6, `js-yaml` 4.3.2,
`happy-dom` 20.14.7); no fuerces `brace-expansion` a ≥ 5 sin revisar a sus consumidores.

## Avisos de peers conocidos

`pnpm peers check` informa `@tiptap/*` (ya existía antes: `@nuxt/ui` fija 3.24 y algunas
extensiones piden 3.27; la app no usa el editor), `vite-plugin-inspect` / `vite-dev-rpc` (piden
vite ≤ 7; solo devtools) y `oxc-parser` para `unctx`. Ninguno afecta al build de producción.
