import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { PageDots, usePageSlide } from "./PageDots"

const PAGES = ["Accounts", "Wallet", "Savings"]

/** The dots on their own: a tap slides the dark to its page. */
function Pager({ start }: { start: number }) {
  const [at, setAt] = useState(start)
  return <PageDots pages={PAGES} at={at} onPage={setAt} slide={usePageSlide(at)} />
}

const meta = {
  title: "Navigation/PageDots",
  component: Pager,
  args: { start: 0 },
} satisfies Meta<typeof Pager>

export default meta
type Story = StoryObj<typeof meta>

export const First: Story = {}

export const Last: Story = { args: { start: 2 } }
