import { AztecAddress } from "@aztec/aztec.js/addresses"

interface ArrayTableProps {
  data: any[]
  columnName?: string
}

export function ArrayTable({ data, columnName = "Item" }: ArrayTableProps) {
  if (!data || data.length === 0) return null

  const formatValue = (value: any): string => {
    if (value instanceof AztecAddress) {
      return value.toString()
    }
    if (typeof value === "object" && value !== null) {
      return JSON.stringify(value)
    }
    return String(value)
  }

  return (
    <div className="relative overflow-hidden rounded-md border border-gray-200 dark:border-gray-800">
      <div className="max-h-[600px] overflow-auto">
        <table className="w-full table-fixed">
          <thead>
            <tr className="border-b border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-gray-900">
              <th className="px-4 py-3 text-left text-sm font-medium text-gray-900 dark:text-gray-100">
                {columnName}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
            {data.map((item, idx) => (
              <tr key={idx} className="bg-white dark:bg-gray-950">
                <td className="whitespace-pre px-4 py-3 font-mono text-sm text-gray-700 dark:text-gray-300">
                  {formatValue(item)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
