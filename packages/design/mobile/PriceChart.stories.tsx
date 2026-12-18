import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { PriceChart } from "./PriceChart"

const RISING = [1712, 1698, 1720, 1735, 1729, 1748, 1761, 1755, 1772, 1790, 1784, 1801]
const FALLING = [...RISING].reverse()

function Scrubbed(args: Omit<Parameters<typeof PriceChart>[0], "point" | "onPoint">) {
  const [point, setPoint] = useState<number>()
  return <PriceChart {...args} point={point} onPoint={setPoint} />
}

const meta = {
  title: "Payments/PriceChart",
  component: Scrubbed,
  args: { values: RISING, tone: "up", label: "ETH price, 1D" },
} satisfies Meta<typeof Scrubbed>

export default meta
type Story = StoryObj<typeof meta>

export const Rising: Story = {}

export const Falling: Story = { args: { values: FALLING, tone: "down" } }

export const Level: Story = { args: { values: [1750, 1750, 1750], tone: "flat" } }
