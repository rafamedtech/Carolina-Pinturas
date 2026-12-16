import { h } from 'vue'
import { UBadge } from '#components'
import type { TableColumn } from '@nuxt/ui'
import type { InternalExpenseRecord } from '#shared/types/internal-expense'
import { formatDate } from '~/utils/datetime'
import { internalExpenseProducts, internalExpenseTotal } from '~/utils/expense'

export function useInternalExpenseListTable() {
  const columns: TableColumn<InternalExpenseRecord>[] = [{
    accessorKey: 'folio',
    header: 'Folio',
    cell: ({ row }) => `GI-${row.original.folio}`
  }, {
    accessorKey: 'date',
    header: 'Fecha',
    cell: ({ row }) => formatDate(row.original.date)
  }, {
    accessorKey: 'reason',
    header: 'Motivo'
  }, {
    id: 'products',
    header: 'Productos',
    cell: ({ row }) => internalExpenseProducts(row.original)
  }, {
    accessorKey: 'warehouse',
    header: 'Almacén'
  }, {
    id: 'createdBy',
    header: 'Registró',
    cell: ({ row }) => row.original.createdBy.name
  }, {
    accessorKey: 'status',
    header: 'Estado',
    cell: ({ row }) => h(UBadge, {
      label: row.original.status === 'anulado' ? 'Anulado' : 'Vigente',
      color: row.original.status === 'anulado' ? 'neutral' : 'success',
      variant: 'subtle'
    })
  }, {
    accessorKey: 'totalCost',
    header: () => h('div', { class: 'text-right' }, 'Costo'),
    cell: ({ row }) => h('div', {
      class: ['text-right font-semibold', row.original.status === 'anulado' ? 'text-muted line-through' : 'text-highlighted']
    }, internalExpenseTotal(row.original))
  }]
  return { columns }
}
