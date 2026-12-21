import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { TextTabs } from "./TextTabs"

type Tab = "transactions" | "pending"

const ITEMS = [
  { key: "transactions", label: "Transactions" },
  { key: "pending", label: "Pending" },
] as const

function Tabs({ initial }: { initial: Tab }) {
  const [tab, setTab] = useState<Tab>(initial)
  return <TextTabs items={ITEMS} value={tab} onChange={setTab} />
}

const meta = {
  title: "Navigation/TextTabs",
  component: Tabs,
  args: { initial: "transactions" },
} satisfies Meta<typeof Tabs>

export default meta
type Story = StoryObj<typeof meta>

export const Transactions: Story = {}

export const Pending: Story = { args: { initial: "pending" } }
