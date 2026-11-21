import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { View } from "react-native"
import { TabBar, type TabBarItem } from "./TabBar"
import { Text } from "./Text"

type Tab = "wallet" | "activity"

const TABS: readonly TabBarItem<Tab>[] = [
  { name: "wallet", icon: "wallet", label: "Wallet" },
  { name: "activity", icon: "history-clock", label: "Activity" },
]

function Bar({ initial }: { initial: Tab }) {
  const [tab, setTab] = useState(initial)
  return (
    <TabBar tabs={TABS} activeTab={tab} onTabChange={(next: Tab) => setTab(next)}>
      {(page) => (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text variant="heading">{TABS.find(({ name }) => name === page)?.label}</Text>
        </View>
      )}
    </TabBar>
  )
}

const meta = {
  title: "Navigation/TabBar",
  component: Bar,
  parameters: { layout: "fullscreen" },
  args: { initial: "wallet" },
} satisfies Meta<typeof Bar>

export default meta
type Story = StoryObj<typeof meta>

export const Wallet: Story = {}

export const Activity: Story = { args: { initial: "activity" } }
