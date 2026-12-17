import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { ScrollView, View } from "react-native"
import { Disc } from "./Disc"
import { ListRow } from "./ListRow"
import { SearchDock, type SearchDockTab } from "./SearchDock"
import { Text } from "./Text"
import { size } from "./tokens"

type Tab = "accounts" | "wallet" | "savings"

const TABS: readonly SearchDockTab<Tab>[] = [
  { name: "accounts", icon: "home", label: "Accounts" },
  { name: "wallet", icon: "wallet", label: "Wallet" },
  { name: "savings", icon: "chart-line-up", label: "Savings" },
]

function Dock({ initial }: { initial: Tab }) {
  const [tab, setTab] = useState(initial)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Text variant="heading">{TABS.find(({ name }) => name === tab)?.label}</Text>
      </View>
      <SearchDock<Tab>
        menu={{ tabs: TABS, activeTab: tab, onTabChange: setTab }}
        open={open}
        onOpen={() => setOpen(true)}
        onClose={() => setOpen(false)}
        onClosed={() => setQuery("")}
        value={query}
        onChangeText={setQuery}
        label="Search people, activity and pages"
        placeholder="Search or send"
        clear={{ label: "Clear", onPress: () => setQuery("") }}
      >
        {(scroll) => (
          <ScrollView
            onContentSizeChange={scroll.onContentSizeChange}
            style={{ flexGrow: 0, flexShrink: 1 }}
            keyboardShouldPersistTaps="handled"
          >
            <ListRow
              size="large"
              leading={<Disc icon="arrow-up-right-bold" tone="onBrand" size={size.avatar} />}
              title={query ? `Send $20.00 to @${query}` : "Send"}
              subtitle={query ? `${query}.zk.money` : "“send 10 to @leo”"}
              hit="arrow-up-right-bold"
              onPress={() => setOpen(false)}
            />
            <ListRow
              size="large"
              leading={<Disc icon="arrow-down-left-bold" tone="control" size={size.avatar} />}
              title="Receive"
              subtitle="“request 20”"
              onPress={() => setOpen(false)}
            />
          </ScrollView>
        )}
      </SearchDock>
    </View>
  )
}

const meta = {
  title: "Navigation/SearchDock",
  component: Dock,
  parameters: { layout: "fullscreen" },
  args: { initial: "wallet" },
} satisfies Meta<typeof Dock>

export default meta
type Story = StoryObj<typeof meta>

export const Wallet: Story = {}

export const Savings: Story = { args: { initial: "savings" } }
