import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { action } from "storybook/actions"
import { NetworkPicker, type NetworkOption } from "./NetworkPicker"

const NETWORKS: NetworkOption[] = [
  { key: "ethereum", name: "Ethereum", line: "Arrives as DAI" },
  { key: "8453", name: "Base", line: "Arrives as USDC" },
  { key: "42161", name: "Arbitrum", line: "Arrives as USDC" },
  { key: "9745", name: "Plasma", line: "Arrives as USDT" },
]

function Picking() {
  const [current, setCurrent] = useState("ethereum")
  return (
    <NetworkPicker
      label="Network"
      change="Change"
      options={NETWORKS}
      current={current}
      onPick={setCurrent}
    />
  )
}

const meta = {
  title: "Rows & Lists/NetworkPicker",
  component: NetworkPicker,
  args: {
    label: "Network",
    change: "Change",
    options: NETWORKS,
    current: "ethereum",
    onPick: action("pick"),
  },
} satisfies Meta<typeof NetworkPicker>

export default meta
type Story = StoryObj<typeof meta>

export const Ethereum: Story = {}

export const NoLogo: Story = { args: { current: "9745" } }

export const OnlyOne: Story = { args: { options: NETWORKS.slice(0, 1) } }

export const Interactive: Story = { render: () => <Picking /> }
