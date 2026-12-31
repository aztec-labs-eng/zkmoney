import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { usePageSlide } from "./PageDots"
import { PageStrip } from "./PageStrip"
import { StatusPill } from "./StatusPill"
import { Text } from "./Text"

const PAGES = ["Accounts", "Wallet", "Savings"]
const FIGURES = ["$16,858.89", "$4,218.37", "$12,640.52"]

/**
 * Three balances that a sideways swipe or the dots slide between. With money arriving, Savings has a
 * pill under its figure, so the strip grows and shrinks as it slides to and from Savings.
 */
function Strip({ start, arriving = false }: { start: number; arriving?: boolean }) {
  const [at, setAt] = useState(start)
  const slide = usePageSlide(at)
  return (
    <PageStrip pager={{ pages: PAGES, at, onPage: setAt, slide }}>
      {(index) => (
        <>
          <Text variant="heroFit" align="center" numberOfLines={1}>
            {FIGURES[index]}
          </Text>
          {arriving && index === 2 && (
            <StatusPill tone="pending" icon="circle-notch" label="+$250.00 on its way" />
          )}
        </>
      )}
    </PageStrip>
  )
}

const meta = {
  title: "Navigation/PageStrip",
  component: Strip,
  args: { start: 0 },
} satisfies Meta<typeof Strip>

export default meta
type Story = StoryObj<typeof meta>

export const Balances: Story = {}

export const FromWallet: Story = { args: { start: 1 } }

export const SavingsArriving: Story = { args: { start: 1, arriving: true } }
