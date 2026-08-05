import type { Meta, StoryObj } from "@storybook/react-vite"
import {
  DataTable,
  EmptyState,
  StatusBadge,
  StatusPill,
  type DataTableColumn,
} from "@obsidion/web-ds"
import { useState } from "react"

interface DemoRow {
  id: string
  version: string
  portal: string
  token: string
  amount: string
  status: "pending" | "failed"
}

const ROWS: DemoRow[] = [
  {
    id: "1",
    version: "v5",
    portal: "before 12 Jan",
    token: "BOLD",
    amount: "900.00",
    status: "pending",
  },
  {
    id: "2",
    version: "v5",
    portal: "after 12 Jan",
    token: "BOLD",
    amount: "75.00",
    status: "pending",
  },
  { id: "3", version: "v6", portal: "current", token: "GILD", amount: "120.00", status: "failed" },
]

const COLUMNS: DataTableColumn<DemoRow>[] = [
  { key: "version", header: "Version", width: "90px", render: (r) => r.version },
  { key: "portal", header: "Portal", width: "140px", render: (r) => r.portal },
  { key: "token", header: "Token", width: "90px", render: (r) => r.token },
  { key: "amount", header: "Amount", align: "right", render: (r) => r.amount },
]

const meta = {
  title: "Rows & Lists/DataTable",
  component: DataTable<DemoRow>,
} satisfies Meta<typeof DataTable<DemoRow>>

export default meta
type Story = StoryObj<typeof meta>

const base = { columns: COLUMNS, rows: ROWS, rowKey: (r: DemoRow) => r.id }

export const Basic: Story = {
  args: base,
  render: () => <DataTable {...base} />,
}

export const ClickableSelected: Story = {
  args: base,
  render: () => <ClickableDemo />,
}

export const RightAlignedAmounts: Story = {
  args: base,
  render: () => (
    <DataTable
      columns={[
        COLUMNS[0],
        COLUMNS[3],
        { ...COLUMNS[3], key: "fee", header: "Fee", render: () => "0.35" },
      ]}
      rows={ROWS}
      rowKey={(r) => r.id}
    />
  ),
}

export const WithPillCells: Story = {
  args: base,
  render: () => (
    <DataTable
      columns={[
        ...COLUMNS,
        {
          key: "status",
          header: "Status",
          width: "130px",
          render: (r) =>
            r.status === "pending" ? (
              <StatusBadge label="Pending" badgeStyle="pending" />
            ) : (
              <StatusPill label="Failed" icon="x-circle" iconColor="var(--accent-pink)" />
            ),
        },
      ]}
      rows={ROWS}
      rowKey={(r) => r.id}
    />
  ),
}

export const Empty: Story = {
  args: base,
  render: () => (
    <DataTable
      columns={COLUMNS}
      rows={[]}
      rowKey={(r: DemoRow) => r.id}
      empty={<EmptyState title="No deposits found" body="Run a scan from Overview first." />}
    />
  ),
}

function ClickableDemo() {
  const [selected, setSelected] = useState("1")
  return <DataTable {...base} selectedKey={selected} onRowClick={(r) => setSelected(r.id)} />
}
