import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { usePageSlide } from "./PageDots"
import { PageStrip } from "./PageStrip"
import { Text } from "./Text"
import { space } from "./tokens"

const PAGES = ["Accounts", "Wallet", "Savings"]
const HEADS = [
  { label: "Total value", whole: "$16,858", cents: ".89" },
  { label: "Wallet", whole: "$4,218", cents: ".37" },
  { label: "Savings", whole: "$12,640", cents: ".52" },
]

/** Three balances that a sideways swipe or the dots slide between. */
function Strip({ start }: { start: number }) {
  const [at, setAt] = useState(start)
  const slide = usePageSlide(at)
  return (
    <View style={styles.frame}>
      <PageStrip pager={{ pages: PAGES, at, onPage: setAt, slide }}>
        {(index) => (
          <View style={styles.head}>
            <Text variant="stage">{HEADS[index]!.label}</Text>
            <Text variant="heroFit" numberOfLines={1}>
              {HEADS[index]!.whole}
              <Text variant="cents" tone="secondary">
                {HEADS[index]!.cents}
              </Text>
            </Text>
          </View>
        )}
      </PageStrip>
    </View>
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

const styles = StyleSheet.create({
  frame: { paddingVertical: space[24] },
  head: { alignItems: "center", gap: space[12] },
})
