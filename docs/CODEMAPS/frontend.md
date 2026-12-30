<!-- Generado: 2026-12-21 | commit: 2e99ab8 | archivos: 38 páginas + 158 componentes + 25 composables + 34 utils -->
# Frontend — siigo-pinturas

Nuxt 4 `app/`. Módulos: `@nuxt/ui`, `@vueuse/nuxt`, `@nuxt/eslint`; Supabase vía `app/plugins/supabase.client.ts`; capa `@rafamedtech/nuxt-shared`.
Guardas: `app/middleware/auth.global.ts` + `useAuth()` + `roleAccess.canAccessAppPath` (repartidor → solo /ventas; igualaciones → /igualaciones y detalle; /compras y su detalle: admin y mostrador (recepciones); /compras/nueva, /compras/cuentas-por-pagar, /compras/estados-de-cuenta y /compras/historial solo admin; /cobranza solo admin (consulta lee); consulta sin rutas de alta/edición ni /configuracion). Públicas: /lista-precios, /login, /recuperar-contrasena.
Patrón: páginas finas que montan un componente de módulo. Listados con `ListPage`/`ListLayout`/`ListViews` locales (`app/components/list`) + `useTableQuery` (estado en URL). Guía: `docs/listados.md`, `docs/ui-components.md`.

## Páginas → componente raíz → API
/ → HomeDashboard (useSalesDashboard) → /api/dashboard/summary
/ventas, /igualaciones → OrdersOrderList (useOrderListTable) → /api/orders
/pedidos-internos → redirige a /ventas?view=internos (columnas OT, Unidad, vehículo, cliente del taller, material; cliente, estado de pago y total ocultos por omisión)
/ventas/nuevo-pedido, /ventas/nueva-cotizacion, /ventas/[id]/editar → OrdersOrderEditor (useOrderDraft) → /api/orders, /api/siigo/customers, /api/siigo/products
/ventas/nuevo-pedido?tipo=interno|carroceria → OrdersOrderEditor `internal-kind` (admin, mostrador; middleware de página). Carrocería: una tarjeta «Orden de trabajo e información general» (OrderCustomerFields `body-shop` + slot `lead` con CvrServiceOrderPicker, useCvrServiceOrderSearch → /api/cvr/service-orders, obligatorio), cliente fijo, entrega en mostrador, sin teléfono/domicilio/método de pago; se crea con `paymentMethod` nulo y solo «Guardar pedido» (el pago se registra en el detalle)
/ventas/[id] → OrdersOrderDetail → /api/orders/[id] (+ payments, siigo-invoice, status…)
/ventas/[id]/cotizacion, /ventas/[id]/ticket → impresión (sin layout; usePrinterSettings, useTicketPrinter, useBluetoothPrinter)
/clientes → CustomersCustomerCatalog (useCustomersCatalog) → /api/siigo/customers
/clientes/[id], /proveedores/[id] → detalle Siigo (tipología: Interno / Regular · factura / Sin factura; `docs/clientes-tipologia.md`) + CustomerEditForm, CustomerRolesCard, CustomerOrdersTable
/proveedores → redirige a /clientes?view=proveedores
/productos → ProductsProductCatalog (useProductManagementCatalog)
/productos/[id] → ProductDetailFields, InventoryProductStock, ProductActivity
/productos/nuevo, /productos/[id]/editar → ProductsProductEditor (useProductMutation, useProductWriteRecovery)
/lista-precios → PricesPriceCatalog (pública) → /api/catalog/prices
/compras → PurchasesPurchaseList · /compras/nueva → PurchaseDraftForm · /compras/[id] → PurchaseDetail · /compras/cuentas-por-pagar → PurchasePayables (GET /api/purchases/payables; PayablePaymentModal, OpeningInvoiceModal, OpeningInvoiceDetail) · /compras/estados-de-cuenta → SupplierStatementList · /compras/estados-de-cuenta/[id] → SupplierStatementDetail · /compras/historial → PurchaseHistory (partidas, costo, última compra)
/inventario → InventoryDashboard (useInventoryAction) → /api/inventory/*
/pagos → PaymentsPaymentList (usePaymentListTable) → /api/payments
/cobranza → ReceivablesReceivableList (ReceivableOverview, ReceiptModal) → /api/receivables · /cobranza/cobros/[id] → ReceivablesReceiptDetail (admin y consulta)
/gastos?tipo=operativos|internos → ExpensesExpenseList (useExpenseListTable) → /api/expenses · ExpensesInternalExpenseList (useInternalExpenseListTable) → /api/internal-expenses. «Agregar gasto» despliega Gasto operativo / Gasto interno (`expenseCreateItems`)
/repartidores, /repartidores/[id] → RepartidoresRepartidorCatalog / ListLayout → /api/repartidores
/reportes → ReportsPeriodControls, ReportsDashboard (useBusinessReports) → /api/reports/summary
/configuracion (`tab`: general, inventory, accounts) → SettingsInventory, SettingsCashAccounts, SettingsUserPermissions, estado Siigo → /api/siigo/status, /api/users, /api/cvr/cash-account-rules
/login, /recuperar-contrasena, /actualizar-contrasena → AuthCard + Auth* de la capa

## Componentes (`app/components`)
raíz: SiigoLoadingOverlay, TeamsMenu, UserMenu · auth: AuthCard · dev: DevQuickLogin (solo `bun run dev:local`, login rápido del seed) · detail: DetailBreadcrumbs, DetailTabs (locales, no en la capa)
list: ListFilterFields, ListFiltersModal, ListLayout, ListPage, ListViews
orders/: OrderList(+Cards), OrderEditor (columna derecha: OrderHistoryPanel `card`; «Agregar producto» = OrderProductAddModal abierto desde el header de OrderLinesTable), OrderDetail, OrderDetailItems, OrderLinesTable, OrderLineCards, OrderProductAddModal (+OrderProductPicker), OrderCustomerFields (alta rápida = CustomersCustomerCreateModal), OrderCustomerBalance, OrderCancelModal, OrderHistoryPanel (sección en OrderStatusPanel o tarjeta en el editor; modal «Ver todos»), OrderHistoryList, OrderItemComposition, OrderItemDeleteModal, OrderFormActions, OrderDatePicker, OrderDateRangePicker, InternalOrderCustomersModal, InternalOrderTypeModal (Nuevo › Pedido interno), CvrServiceOrderPicker, OrderWorkshopJobCard (detalle de Carrocería: «Trabajo del taller», vincular OT; «Cambiar orden» y «Quitar» solo admin, sin dato «Vinculada»), OrderStatusPanel, OrderStatusBadge, OrderReviewActions (acciones «Guardar» del editor), OrderReturnModal (devoluciones CVR-05), OrderRepartidorAddModal, OrderListPreviewModal (vista previa desde la lista), OrderProductDetails, PrinterSettingsModal
orders/payments/: OrderPaymentsCard, OrderPaymentsModal, OrderPaymentSiigoModal, OrderPaymentVoidModal, OrderHistoricalReceiptModal · orders/: OrderCreditCard, OrderCreditModal (crédito del pedido)
receivables/: ReceivableList, ReceivableOverview, ReceiptModal, ReceiptDetail
orders/siigo/: OrderSiigoInvoiceCard, OrderSiigoInvoiceModal, OrderHistoricalInvoiceModal
customers/: CustomerCatalog (Nuevo registro + columna Tipo), CustomerCreateModal (solo alta básica; con factura se crea en Siigo), CustomerEditForm (`basic-mode`; clientes con factura de solo lectura en el detalle, `customerManagedInSiigo`), CustomerInvoiceRequirement, CustomerOrdersTable, CustomerRolesCard, DeleteModal
products/: ProductCatalog, ProductEditor, ProductForm, Product{General,Price,Availability,Composition,Brand,Image}Fields, ProductDetailFields, ProductActivity(+Table), ProductPurchaseCost, ProductSearch, ProductStatusAction, ProductWriteRecovery, SatPicker
purchases/: PurchaseList, PurchaseDraftForm, PurchaseDraftTotals, PurchaseDetail, PurchaseReceipts, PurchaseInvoice, PurchaseInvoices, PurchasePayables, PurchaseHistory, PayablesOverview, PayablesProviders, PayablePaymentModal, PayableSupplierSelect, OpeningInvoiceModal, OpeningInvoiceDetail, SupplierStatementList, SupplierStatementDetail, StatementDifferenceModal, StatementExtraModal (conciliación de estados de cuenta), PurchaseDate, PurchaseReasonModal
inventory/: InventoryDashboard, InventoryStockTable, InventoryMovementForm, InventoryMovementsTable, InventoryRecentMovements, InventoryCountForm, InventoryCountProductPicker, InventoryWarehouseForm, InventoryWarehousePicker (selector; `readonly` para roles sin permiso en el pedido), InventoryOrderStock, InventoryProductStock, InventorySummary(+Metrics), InventoryValuation
home/: HomeDashboard, HomeStats, HomeSales, HomeChart.client/.server, HomeBreakdowns, HomeTopProducts, HomePeriodSelect, HomeDateRangePicker, HomeMonthPicker
reports/: ReportsDashboard, ReportsPeriodControls, ReportsPeriodAnalysis, ReportsPaceComparison, ReportsWeeklySales, ReportsProfitStatement, ReportsCashFlowChart.client, ReportsExpenseDetails, ReportsPurchaseInvoices, ReportsSummaryCardsAdapter
expenses/: ExpenseList(+Cards), ExpenseAddModal, InternalExpenseList(+Cards), InternalExpenseAddModal, InternalExpenseDetailModal · payments/: PaymentList(+Cards) · prices/: PriceCatalog, PriceList, PriceSearch, PriceDetailModal · repartidores/: RepartidorCatalog · settings/: CashAccounts (reglas de cuenta por método de pago), Inventory, InventoryDefaultWarehouse, InventoryTracking, InventoryWarehouses, MembersList, UserPermissions · inbox/: InboxList, InboxMail

## Composables
useAuth · useUserSwitchMenu (capa, en UserMenu) · useTableQuery · useListFilterBindings · use{Order,Payment,Expense,InternalExpense}ListTable · useOrderDraft · useCvrServiceOrderSearch · useCustomersCatalog · useProductsCatalog · useProductManagementCatalog · useProductMutation · useProductWriteRecovery · usePriceCatalog · usePurchaseAction · useInventoryAction · useRepartidoresCatalog · useSalesDashboard · useBusinessReports · useCsvExport · useSiigoLoading · usePrinterSettings · useTicketPrinter · useBluetoothPrinter

## app/utils
roleAccess (permisos; `canManageReceivables`, `canClearInvoiceRequirement`) · receivables · orderPayment, orderStatus, orderDiscount, orderCreation, orderNavigation · purchaseFormat, purchasePayables, purchaseSupplierPdf · siigoCustomer*, siigoProduct*, siigoStreet (abrevia la calle al tope de 20 caracteres de Siigo), siigoMexico{States,Cities,Country}, satFiscalRegimes · customerCatalog, customerTypology (tipología `internal`/`invoice`/`basic`, deriva RFC genérico y correo sintético), productCatalogTabs · expense · tableQuery, dateFilterPresets, reportPeriods · navigationIcons · cvrServiceOrder · apiError (lee el `statusMessage` del error de `useFetch`; tipo `unknown` desde Nuxt 4.7), dashboardFormatters, datetime, devLocal · authSchemas, supabaseCookies
