import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { FilterChips } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/FilterChips",
  component: FilterChips,
} satisfies Meta<typeof FilterChips>

export default meta
type Story = StoryObj<typeof meta>

const options = [
  { value: "all", label: "All" },
  { value: "wallet", label: "Wallet" },
  { value: "savings", label: "Savings" },
  { value: "requests", label: "Requests" },
]

export const Activity: Story = {
  args: { options, value: "all", onChange: () => {}, ariaLabel: "Filter activity" },
  render: ({ ariaLabel }) => {
    const [value, setValue] = useState("all")
    return <FilterChips options={options} value={value} onChange={setValue} ariaLabel={ariaLabel} />
  },
}

const types = [
  { value: "sent", label: "Sent" },
  { value: "received", label: "Received" },
  { value: "deposits", label: "Deposits" },
  { value: "withdrawals", label: "Withdrawals" },
  { value: "moves", label: "Moves" },
  { value: "earnings", label: "Earnings" },
]

/** Any number pressed on and off, in the filter panel's outlined look. */
export const MultiSelectOutline: Story = {
  args: {
    options: types,
    values: ["earnings"],
    onToggle: () => {},
    ariaLabel: "Type",
    variant: "outline",
  },
  render: ({ ariaLabel, variant }) => {
    const [values, setValues] = useState<readonly string[]>(["earnings"])
    return (
      <div style={{ width: 298 }}>
        <FilterChips
          options={types}
          ariaLabel={ariaLabel}
          variant={variant}
          values={values}
          onToggle={(value) =>
            setValues(
              values.includes(value) ? values.filter((v) => v !== value) : [...values, value],
            )
          }
        />
      </div>
    )
  },
}

/** Neither chip pressed means both accounts; pressing the selected chip clears it. */
export const Deselectable: Story = {
  args: {
    options: [
      { value: "wallet", label: "Wallet" },
      { value: "savings", label: "Savings" },
    ],
    value: "savings",
    onChange: () => {},
    allowDeselect: true,
    ariaLabel: "Account",
    variant: "outline",
  },
  render: ({ options, ariaLabel, variant }) => {
    const [value, setValue] = useState<string | undefined>("savings")
    return (
      <FilterChips
        options={options}
        ariaLabel={ariaLabel}
        variant={variant}
        allowDeselect
        value={value}
        onChange={setValue}
      />
    )
  },
}

/** A chosen custom range carries the pencil that reopens it. */
export const TrailingIcon: Story = {
  args: {
    options: [
      { value: "7d", label: "Last 7 days" },
      { value: "30d", label: "Last 30 days" },
      { value: "year", label: "This year" },
      { value: "custom", label: "1 Nov – 13 Nov", trailingIcon: "edit-line" },
    ],
    value: "custom",
    onChange: () => {},
    ariaLabel: "Date",
    variant: "outline",
  },
  render: ({ options, ariaLabel, variant }) => {
    const [value, setValue] = useState("custom")
    return (
      <div style={{ width: 298 }}>
        <FilterChips
          options={options}
          ariaLabel={ariaLabel}
          variant={variant}
          value={value}
          onChange={setValue}
        />
      </div>
    )
  },
}
