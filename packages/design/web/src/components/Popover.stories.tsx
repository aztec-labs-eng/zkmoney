import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import {
  FilterChips,
  FilterPanel,
  FilterSection,
  PillButton,
  Popover,
  PrimaryGradientButton,
} from "@obsidion/web-ds"

const meta = {
  title: "Sheets & Modals/Popover",
  component: Popover,
  decorators: [
    (Story) => (
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "flex-end",
          minHeight: 680,
        }}
      >
        {Story()}
      </div>
    ),
  ],
} satisfies Meta<typeof Popover>

export default meta
type Story = StoryObj<typeof meta>

const accounts = [
  { value: "wallet", label: "Wallet" },
  { value: "savings", label: "Savings" },
]
const vaults = [
  { value: "all", label: "All vaults" },
  { value: "usds", label: "USDS" },
  { value: "susde", label: "sUSDe" },
]
const types = [
  { value: "sent", label: "Sent" },
  { value: "received", label: "Received" },
  { value: "deposits", label: "Deposits" },
  { value: "withdrawals", label: "Withdrawals" },
  { value: "moves", label: "Moves" },
  { value: "earnings", label: "Earnings" },
]
const statuses = [
  { value: "completed", label: "Completed" },
  { value: "progress", label: "In progress" },
  { value: "failed", label: "Failed" },
]
const dates = [
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "year", label: "This year" },
  { value: "custom", label: "Custom range" },
]

const toggle = (list: readonly string[], value: string) =>
  list.includes(value) ? list.filter((v) => v !== value) : [...list, value]

function ActivityFilters({ titleId, onDone }: { titleId?: string; onDone?: () => void }) {
  const [account, setAccount] = useState<string | undefined>("savings")
  const [vault, setVault] = useState("all")
  const [type, setType] = useState<readonly string[]>(["earnings"])
  const [status, setStatus] = useState<readonly string[]>([])
  const [date, setDate] = useState<string | undefined>("30d")
  return (
    <FilterPanel
      title="Filters"
      titleId={titleId}
      action={{
        label: "Reset",
        onClick: () => {
          setAccount(undefined)
          setVault("all")
          setType([])
          setStatus([])
          setDate(undefined)
        },
      }}
      footer={<PrimaryGradientButton title="Show results" onClick={onDone} />}
    >
      <FilterSection label="Account">
        <FilterChips
          variant="outline"
          options={accounts}
          value={account}
          onChange={setAccount}
          allowDeselect
        />
        {account === "savings" && (
          <FilterSection label="Vault" nested>
            <FilterChips variant="outline" options={vaults} value={vault} onChange={setVault} />
          </FilterSection>
        )}
      </FilterSection>
      <FilterSection label="Type">
        <FilterChips
          variant="outline"
          options={types}
          values={type}
          onToggle={(value) => setType(toggle(type, value))}
        />
      </FilterSection>
      <FilterSection label="Status">
        <FilterChips
          variant="outline"
          options={statuses}
          values={status}
          onToggle={(value) => setStatus(toggle(status, value))}
        />
      </FilterSection>
      <FilterSection label="Date">
        <FilterChips
          variant="outline"
          options={dates}
          value={date}
          onChange={setDate}
          allowDeselect
        />
      </FilterSection>
    </FilterPanel>
  )
}

/** The Activity filters under the desktop Filters pill. */
export const Filters: Story = {
  args: {
    open: true,
    onClose: () => {},
    id: "activity-filters",
    ariaLabelledBy: "activity-filters-title",
    content: null,
    children: null,
  },
  render: (args) => {
    const [open, setOpen] = useState(args.open)
    return (
      <Popover
        {...args}
        open={open}
        onClose={() => setOpen(false)}
        content={<ActivityFilters titleId={args.ariaLabelledBy} onDone={() => setOpen(false)} />}
      >
        <PillButton
          label="Filters"
          icon="equalizer-line"
          size="control"
          ariaExpanded={open}
          ariaControls={args.id}
          ariaHasPopup="dialog"
          onClick={() => setOpen(!open)}
        />
      </Popover>
    )
  },
}

/** On a short window the sections scroll and the header and button stay in view. */
export const ShortWindow: Story = {
  ...Filters,
  decorators: [
    (Story) => (
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "flex-end" }}>
        {Story()}
      </div>
    ),
  ],
}
