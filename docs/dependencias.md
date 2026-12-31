# Dependencias de marco

Versiones objetivo: **nuxt `^4.7.1`** y **@nuxt/ui `^4.13.3`** (antes `^4.4.8` y `^4.9.0`).
`@rafamedtech/nuxt-shared` en `0.14.0` (agrega `/siigo-mexico`): sus `peerDependencies` ya admiten estas versiones.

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
| Tras refrescar `@tiptap/*` (audit fuera de `--prod`) | 3 | 20 | 0 | 0 |

Ningún paquete con hallazgos (de cualquier severidad) queda en `.output/server/node_modules`.

### Cambios del PR B

- **`@unovis/ts` y `@unovis/vue` eliminados** de `package.json`: sin imports en `app/`, `server/`,
  `shared/` ni en la capa. Con ellos sale `maplibre-gl` (crítico) del lockfile, y su entrada en
  `allowBuilds`.
- **`zod` `^4.6.7`** como dependencia directa (antes `^4.4.3`, ALTO y alcanzable en el servidor). Es
  la única instancia del lockfile, también para @nuxt/ui y la capa; no necesita override.

### Overrides aplicados (`overrides` de `package.json`)

> Desde la migración a Bun (diciembre de 2026) los overrides viven en `package.json`, los scripts
> permitidos en `trustedDependencies` y la antigüedad mínima en `bunfig.toml`. Los comandos `pnpm` de
> este documento son el registro de lo que se ejecutó entonces.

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

### Audit fuera de `--prod` (dev/test)

`pnpm audit` completo (incluye cadenas de desarrollo y pruebas):

| Momento | low | moderate | high | critical |
| --- | --- | --- | --- | --- |
| Antes | 4 | 29 | 11 | 0 |
| Después | 4 | 25 | 0 | 0 |

`pnpm audit --prod`: de 3 / 21 / 1 / 0 a **3 / 20 / 0 / 0** (el alto que quedaba era `@tiptap/core`).

Cambios, probados uno a uno con `pnpm install` + `pnpm test` (159 archivos, 1457 pruebas, en verde tras cada uno):

| Cambio | Cadena | Resultado |
| --- | --- | --- |
| Override `js-yaml: ^4.3.2` | `@nuxt/eslint` → `eslint-typegen` | 4.1.1 → 4.3.3. Mismo mayor |
| `happy-dom` `^20.10.6` → `^21.0.4` en `devDependencies` (sin override) | `@nuxt/test-utils` (entorno de pruebas) | 20.10.6 → 21.0.4. **`^20.14.7` no existe**: la última 20.x es 20.14.6 y solo corrige el moderado; el alto `>=17 <=21.0.3` se corrige únicamente en 21.0.4. Es mayor nuevo pero solo se usa en pruebas; `@nuxt/test-utils` 4.5 pide `happy-dom >=20.0.11`. Las 159 suites pasan sin tocar tests |
| Override `'brace-expansion@^2': ^2.1.7` | `@vue/test-utils` → `js-beautify` → `minimatch` 9 | 2.1.0 → 2.1.8 (corrige también el moderado de 2.1.7). El selector `@^2` deja intacto `brace-expansion` 5.1.5 de `eslint`/`minimatch` 10. Solo existe en cadena de pruebas (`pnpm why`) |
| `@tiptap/*` re-resueltos a **3.35.3** (solo lockfile) | peers de `@nuxt/ui` | Ver abajo |

**`@tiptap/*` (antes ALTO residual).** @nuxt/ui 4.13.3 declara los 17 paquetes `@tiptap/*` como
peers `^3`, y el lockfile conservaba las versiones 3.24 / 3.27 auto-instaladas (`pnpm update` no
las mueve). Se quitaron del lockfile todos los `@tiptap/*` (entradas de `packages` y `snapshots`) y
se re-resolvió con `pnpm install --fix-lockfile`: ahora los 37 paquetes `@tiptap/*` están en
**3.35.3** (y `@tiptap/y-tiptap`, otro paquete, en 3.3.3), sin mezclar versiones del editor, y `prosemirror-*`
sigue en una sola versión. No hay cambio de `package.json` ni override. La app no usa `UEditor` ni
`@tiptap/*`, así que no cambia el comportamiento. Como el lockfile viene de una re-resolución, el
siguiente `pnpm install` normal ya no vuelve a 3.24.

### Residual (`pnpm audit` completo: 4 low / 25 moderate / 0 high)

Ninguno es alto ni crítico. Alcanzabilidad:

| Paquete | Cadena | Alcanzable |
| --- | --- | --- |
| `hono` (14), `@hono/node-server` (4), `valibot` (1) | `@prisma/client` → `prisma` → `@prisma/dev` | No: servidor de desarrollo de Prisma (`prisma dev`); no se ejecuta ni se empaqueta |
| `vitest` (1), `@vitest/mocker` (2), `glob` (1), `minimatch` 9 (1) | `@nuxt/test-utils` → `vitest-environment-nuxt` | No: solo pruebas. `vitest` 4.1.9 viene fijado por `@nuxt/test-utils`; el corregido es 4.1.12 |
| `postcss-selector-parser` (2) | `@nuxt/eslint` → `eslint-plugin-vue` | No: solo lint |
| `serialize-javascript` (1), `minimatch` 10 (1) | `@nuxt/ui` → `@nuxt/icon` → `@nuxt/devtools-kit` | No: herramientas de build/dev |
| `semver` 6.3.1 (1) | `@rafamedtech/nuxt-shared` → `nuxt` → `@nuxt/nitro-server` (build) | No: no está en `.output` |

En `--prod` quedan 3 low / 20 moderate, todos de estas mismas familias (`hono`, `valibot`,
`@hono/node-server`, `semver`, `serialize-javascript`, `minimatch`); ninguna llega a
`.output/server/node_modules`. Se retirarán al subir `prisma`, `nuxt` o
`@nuxt/test-utils`. No fuerces `brace-expansion` a ≥ 5 sin revisar a sus consumidores.

## Avisos de peers conocidos

`pnpm peers check` informa `vite-plugin-inspect` / `vite-dev-rpc` (piden
vite ≤ 7; solo devtools) y `oxc-parser` para `unctx`. Ninguno afecta al build de producción.
