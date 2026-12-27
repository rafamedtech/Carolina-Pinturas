import { createCurrencyFormatter } from '@rafamedtech/nuxt-shared/utils'
import { UButton, UBadge, NuxtLink, OrdersOrderStatusBadge as OrderStatusBadge } from '#components'
import { toValue, h } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import type { MaybeRefOrGetter } from 'vue'
import { tableQueryField, tableQuerySorting } from '~/utils/tableQuery'
import { formatDate, formatDateTime } from '~/utils/datetime'
import type { TableColumn } from '@nuxt/ui'
import type { SortingState, VisibilityState } from '@tanstack/table-core'
import type { SalesOrderListItem } from '~/types/orders'
import { orderHasPaymentStatus, orderPaymentStatusColor, orderPaymentStatusLabel } from '~/utils/orderPayment'

const MATERIAL_PREVIEW_ITEMS = 3

export function useOrderListTable(options: { returnTo: MaybeRefOrGetter<string>, igualacion?: boolean, billing?: MaybeRefOrGetter<boolean>, internal?: MaybeRefOrGetter<boolean>, pendingPayment?: MaybeRefOrGetter<boolean>, delivered?: MaybeRefOrGetter<boolean>, columnVisibilityKey?: MaybeRefOrGetter<string>, tab?: MaybeRefOrGetter<string> }) {
  const currency = createCurrencyFormatter('MXN')
  const sorting = ref<SortingState>([])
  useTableQuery([tableQueryField('sort', sorting, tableQuerySorting)])
  const baseColumnVisibility: VisibilityState = {
    promisedDate: false,
    rfc: false,
    itemCount: false,
    pendingPaymentTotal: false,
    createdAt: false,
    updatedAt: false
  }
  // Internos: el cliente es casi siempre Carrocería y no se factura; importa el trabajo del taller.
  const internalColumnVisibility: VisibilityState = {
    ...baseColumnVisibility,
    customer: false,
    paymentStatus: false,
    total: false
  }
  const savedColumnVisibility = options.columnVisibilityKey
    ? useLocalStorage<Record<string, VisibilityState>>(options.columnVisibilityKey, {}, {
        initOnMounted: true,
        flush: 'sync'
      })
    : ref<Record<string, VisibilityState>>({})
  const columnVisibility = computed<VisibilityState>({
    get: () => ({
      ...(toValue(options.internal) ? internalColumnVisibility : baseColumnVisibility),
      ...savedColumnVisibility.value[toValue(options.tab) ?? 'all']
    }),
    set: (value) => {
      savedColumnVisibility.value = {
        ...savedColumnVisibility.value,
        [toValue(options.tab) ?? 'all']: value
      }
    }
  })

  const selectedOrder = shallowRef<SalesOrderListItem | null>(null)
  const detailOpen = shallowRef(false)

  function openOrder(order: SalesOrderListItem) {
    selectedOrder.value = order
    detailOpen.value = true
  }

  const { sortableHeader } = useListTableColumns<SalesOrderListItem>()

  const igualacionColumn: TableColumn<SalesOrderListItem> = {
    id: 'igualaciones',
    accessorFn: row => (row.partidas ?? [])
      .filter(item => item.isIgualacion)
      .map(item => item.code)
      .join(' '),
    header: sortableHeader('Igualaciones'),
    cell: ({ row }) => {
      const items = (row.original.partidas ?? []).filter(item => item.isIgualacion)
      if (!items.length) return h('span', { class: 'text-muted' }, '—')
      return h(
        'div',
        { class: 'flex flex-col gap-0.5' },
        items.map(item => h('span', { class: 'text-sm' }, [
          `${item.quantity} x ${item.code}`,
          item.observations
            ? h('span', { class: 'text-muted' }, ` (${item.observations})`)
            : null
        ]))
      )
    }
  }

  const muted = (text: string) => h('span', { class: 'text-muted' }, text)

  const workshopColumns: TableColumn<SalesOrderListItem>[] = [{
    id: 'cvrServiceOrder',
    accessorFn: row => row.cvrServiceOrder?.folio ?? '',
    header: sortableHeader('Orden de trabajo'),
    cell: ({ row }) => {
      const serviceOrder = row.original.cvrServiceOrder
      if (serviceOrder) return h('span', { class: 'font-medium' }, serviceOrder.folio)
      // Otros clientes internos no tienen OT: se identifica el pedido por su cliente.
      return muted(row.original.customer.name)
    }
  }, {
    id: 'cvrVehicleUnit',
    accessorFn: row => row.cvrServiceOrder?.unit || row.cvrServiceOrder?.vehicle || '',
    header: sortableHeader('Unidad'),
    cell: ({ row }) => {
      const serviceOrder = row.original.cvrServiceOrder
      // Sin Unidad se identifica por marca, modelo y año, atenuado para distinguirlo de un alias.
      return serviceOrder?.unit || muted(serviceOrder?.vehicle || '—')
    }
  }, {
    id: 'cvrVehicle',
    accessorFn: row => row.cvrServiceOrder?.vehicle ?? '',
    header: sortableHeader('Vehículo'),
    cell: ({ row }) => row.original.cvrServiceOrder?.vehicle || muted('—')
  }, {
    id: 'cvrCustomer',
    accessorFn: row => row.cvrServiceOrder?.customerName ?? '',
    header: sortableHeader('Cliente del taller'),
    cell: ({ row }) => row.original.cvrServiceOrder?.customerName || muted('—')
  }, {
    id: 'material',
    accessorFn: row => (row.partidas ?? []).map(item => item.name).join(' '),
    header: 'Material',
    cell: ({ row }) => {
      const items = row.original.partidas ?? []
      if (!items.length) return muted('—')
      const shown = items.slice(0, MATERIAL_PREVIEW_ITEMS)
      const summary = items.map(item => `${item.quantity} × ${item.name}`).join('\n')
      return h('div', { class: 'flex max-w-xs flex-col gap-0.5', title: summary }, [
        ...shown.map(item => h('span', { class: 'truncate text-sm' }, `${item.quantity} × ${item.name}`)),
        items.length > shown.length ? muted(`y ${items.length - shown.length} más`) : null
      ])
    }
  }]

  const paymentStatusColumn: TableColumn<SalesOrderListItem> = {
    id: 'paymentStatus',
    accessorFn: row => orderHasPaymentStatus(row.status.key) ? orderPaymentStatusLabel(row.paymentStatus) : '—',
    header: sortableHeader('Estado de pago'),
    cell: ({ row }) => {
      if (!orderHasPaymentStatus(row.original.status.key)) return h('span', { class: 'text-muted' }, '—')
      return h(UBadge, {
        color: orderPaymentStatusColor(row.original.paymentStatus, row.original.orderDate),
        label: orderPaymentStatusLabel(row.original.paymentStatus),
        variant: 'subtle'
      })
    }
  }

  const invoiceStatusColumn: TableColumn<SalesOrderListItem> = {
    id: 'invoiceCreated',
    accessorFn: row => row.invoiceCreated ? 'Facturado' : 'Sin facturar',
    header: sortableHeader('Estado de facturación'),
    cell: ({ row }) => h(UBadge, {
      color: row.original.invoiceCreated ? 'success' : 'warning',
      label: row.original.invoiceCreated ? 'Facturado' : 'Sin facturar',
      variant: 'subtle'
    })
  }

  const siigoInvoiceColumn: TableColumn<SalesOrderListItem> = {
    id: 'siigoInvoice',
    accessorFn: row => row.siigoInvoiceName || row.siigoInvoiceId || '',
    header: 'Factura Siigo',
    cell: ({ row }) => row.original.siigoInvoiceName || row.original.siigoInvoiceId || h('span', { class: 'text-muted' }, 'Sin asignar')
  }

  const totalColumn: TableColumn<SalesOrderListItem> = {
    accessorKey: 'total',
    header: sortableHeader('Total', 'right'),
    cell: ({ row }) => h(
      'div',
      { class: 'text-right font-medium' },
      currency.format(row.original.total)
    )
  }

  const deliveryColumns: TableColumn<SalesOrderListItem>[] = [{
    accessorKey: 'repartidorName',
    header: sortableHeader('Repartidor'),
    cell: ({ row }) => row.original.repartidorName || 'Sin asignar'
  }, {
    accessorKey: 'deliveredAt',
    header: sortableHeader('Fecha de entrega'),
    cell: ({ row }) => formatDate(row.original.deliveredAt)
  }]

  const statusColumn: TableColumn<SalesOrderListItem> = {
    id: 'status',
    accessorFn: row => row.status.sortOrder,
    header: sortableHeader('Estado'),
    cell: ({ row }) => h(OrderStatusBadge, { status: row.original.status })
  }

  const balanceColumn: TableColumn<SalesOrderListItem> = {
    accessorKey: 'balance',
    header: sortableHeader('Saldo pendiente', 'right'),
    cell: ({ row }) => h(
      'div',
      { class: 'text-right font-medium' },
      row.original.balance == null ? '—' : currency.format(row.original.balance)
    )
  }

  const tagsColumn: TableColumn<SalesOrderListItem> = {
    id: 'tags',
    accessorFn: row => (row.tags ?? []).join(', '),
    header: sortableHeader('Etiquetas'),
    cell: ({ row }) => {
      const tags = row.original.tags ?? []
      if (!tags.length) return h('span', { class: 'text-muted' }, '—')
      return h('div', { class: 'flex max-w-xs flex-wrap gap-1' }, tags.map(tag => h(UBadge, {
        key: tag,
        color: 'neutral',
        variant: 'subtle',
        label: tag,
        class: 'max-w-full whitespace-normal break-words'
      })))
    }
  }

  const numberColumn: TableColumn<SalesOrderListItem> = options.igualacion
    ? {
        accessorKey: 'number',
        header: sortableHeader('Pedido'),
        cell: ({ row }) => h(
          UButton,
          {
            'variant': 'link',
            'color': 'primary',
            'class': 'p-0 font-medium',
            'aria-label': `Ver pedido ${row.original.number}`,
            'onClick': () => openOrder(row.original)
          },
          () => row.original.number
        )
      }
    : {
        accessorKey: 'number',
        header: sortableHeader('Pedido'),
        cell: ({ row }) => h(
          NuxtLink,
          {
            'to': {
              path: `/ventas/${encodeURIComponent(row.original.id)}`,
              query: { returnTo: toValue(options.returnTo) }
            },
            'class': 'font-medium text-primary hover:underline',
            'aria-label': `Abrir pedido ${row.original.number}`
          },
          () => row.original.number
        )
      }

  const columns = computed<TableColumn<SalesOrderListItem>[]>(() => [numberColumn, {
    accessorKey: 'orderDate',
    header: sortableHeader('Fecha'),
    cell: ({ row }) => formatDate(row.original.orderDate)
  }, {
    id: 'promisedDate',
    accessorFn: row => row.promisedDate || '',
    header: sortableHeader('Fecha prometida'),
    cell: ({ row }) => formatDate(row.original.promisedDate)
  }, {
    id: 'customer',
    accessorFn: row => row.customer.name,
    header: sortableHeader('Cliente'),
    cell: ({ row }) => row.original.customer.name
  }, ...(toValue(options.internal) ? [...workshopColumns, tagsColumn] : []), {
    id: 'rfc',
    accessorFn: row => row.customer.rfc || '',
    header: sortableHeader('RFC'),
    cell: ({ row }) => row.original.customer.rfc || '—'
  }, {
    accessorKey: 'itemCount',
    header: sortableHeader('Partidas')
  }, ...(options.igualacion ? [igualacionColumn] : [paymentStatusColumn]),
  ...(toValue(options.delivered) ? deliveryColumns : [statusColumn]),
  ...(toValue(options.billing) ? [invoiceStatusColumn, siigoInvoiceColumn] : []), ...(options.igualacion
    ? []
    : toValue(options.pendingPayment)
      ? [balanceColumn, { ...totalColumn, id: 'pendingPaymentTotal' }]
      : [totalColumn]), {
    accessorKey: 'createdAt',
    header: sortableHeader('Creado'),
    cell: ({ row }) => formatDateTime(row.original.createdAt)
  }, {
    accessorKey: 'updatedAt',
    header: sortableHeader('Última actualización'),
    cell: ({ row }) => formatDateTime(row.original.updatedAt)
  }])
  return { columns, sorting, columnVisibility, selectedOrder, detailOpen, openOrder }
}
