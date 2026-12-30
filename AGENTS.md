# Instrucciones del repositorio

## Pruebas en navegador

- Cuando una tarea requiera probar o verificar algo en un navegador, usa el navegador integrado de la conversación.
- Antes de pedir iniciar sesión, revisa si el navegador integrado ya tiene una sesión autenticada del proyecto, especialmente en `http://localhost:3000` (`bun run dev`) o `http://localhost:3001` (`bun run dev:local`, entorno local aislado). Reutiliza esa sesión para las pruebas.
- Solo si el navegador integrado no está disponible, usa el Google Chrome del usuario: revisa las pestañas abiertas de todos los perfiles o conexiones disponibles y busca una sesión autenticada del proyecto. El usuario mantiene una sesión iniciada: reutiliza esa pestaña y ese mismo perfil. Si no la encuentras, abre la página en Chrome para que el usuario pueda iniciar sesión y, una vez autenticado, continúa las pruebas en esa misma sesión.
- No solicites ni captures credenciales del usuario.

## Campos de fecha

- Cada vez que implementes un campo de fecha, usa el componente de calendario de Nuxt UI mediante el selector de fecha reutilizable del proyecto.
- Para mostrar fechas, usa `formatDate`, `formatDateTime` o `formatDateRange` de `app/utils/datetime.ts` (en código compartido o servidor, de `shared/utils/datetime.ts`). El formato visible es `DD/MM/AAAA`; agrega `HH:mm` cuando se necesite la hora. No crees formateadores locales en los componentes.
- Conserva `YYYY-MM-DD` e ISO en los valores de calendarios, filtros, API y base de datos. Las fechas sin hora deben conservar su día; los timestamps se muestran en la zona de México.

## Componentes reutilizables y consistencia visual (obligatorio)

- Para cards de registros en listas móviles (pedidos, pagos, gastos o similares), usa `ListRecordCard`, basada en la card móvil de pedidos. Configura sus props y slots en lugar de duplicar el encabezado, los campos y el resumen. El consumidor controla el breakpoint, la carga, el estado vacío y la lógica de negocio.

- El detalle de producto es la referencia visual del proyecto. Antes de implementar o modificar una interfaz, lee `docs/ui-components.md` y revisa los componentes existentes en `app/components/detail`, `app/components/list` y `App*`.
- Siempre que una card, título, encabezado, botón, métrica, lista de datos, pestaña o tabla corresponda a un patrón existente, usa su componente compartido (`DetailCard`, `DetailPageHeader`, `DetailSectionHeading`, `AppButton`, `DetailFields`, `DetailStatCard`, `DetailHeader`, `DetailTabs`, `DetailTable` o los componentes `List*`). No dupliques su markup/clases ni crees equivalentes por módulo.
- Usa props y slots para variar contenido y comportamiento. Si falta una capacidad reutilizable, amplía el componente compartido manteniendo compatibilidad; si surge un patrón transversal nuevo, créalo sobre Nuxt UI y documenta su contrato en `docs/ui-components.md`.
- Usa Nuxt UI directamente para casos que el catálogo no cubra. Mantén colores semánticos y separa la presentación de permisos, peticiones y lógica de negocio.
- Al modificar pantallas existentes, aplica esta regla en la parte intervenida. Verifica estados de carga/vacíos, accesibilidad y adaptación a escritorio y móvil.
