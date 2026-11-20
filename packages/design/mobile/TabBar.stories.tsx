import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { View } from "react-native"
import { TabBar, type TabBarItem } from "./TabBar"
import { Text } from "./Text"

type Tab = "home" | "request" | "send"

const TABS: readonly TabBarItem<Tab>[] = [
  { name: "home", icon: "home", label: "Home" },
  { name: "request", icon: "arrow-down-left", label: "Requests" },
  { name: "send", icon: "arrow-up-right", label: "Send" },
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
  args: { initial: "home" },
} satisfies Meta<typeof Bar>

export default meta
type Story = StoryObj<typeof meta>

export const Home: Story = {}

export const Send: Story = { args: { initial: "send" } }
