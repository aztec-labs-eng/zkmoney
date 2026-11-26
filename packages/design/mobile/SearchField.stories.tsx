import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { Disc } from "./Disc"
import { ListRow } from "./ListRow"
import { SearchField } from "./SearchField"
import { size, space } from "./tokens"

function Search({
  focused: startFocused,
  found,
  alone = false,
}: {
  focused: boolean
  found: boolean
  /** As a page shows it: a capsule with no button beside it, which a Clear capsule empties. */
  alone?: boolean
}) {
  const [query, setQuery] = useState(found ? "alice" : "")
  const [focused, setFocused] = useState(startFocused)
  return (
    <View style={styles.row}>
      <SearchField
        value={query}
        onChangeText={setQuery}
        focused={focused}
        onFocusChange={setFocused}
        label="Search"
        placeholder={alone ? "Search for a @tag" : "Search"}
        clear={alone ? { label: "Clear", onPress: () => setQuery("") } : undefined}
        alone={alone}
        results={
          found && (
            <ListRow
              size="large"
              leading={<Disc letter="a" size={size.avatar} tone="control" />}
              title="@alice"
              subtitle="zk.money"
              onPress={() => setQuery("")}
            />
          )
        }
      />
      {!alone && <View style={styles.button} />}
    </View>
  )
}

const meta = {
  title: "Navigation/SearchField",
  component: Search,
  args: { focused: false, found: false },
} satisfies Meta<typeof Search>

export default meta
type Story = StoryObj<typeof meta>

export const Empty: Story = {}

export const Focused: Story = { args: { focused: true } }

export const Found: Story = { args: { focused: true, found: true } }

export const OnContacts: Story = { args: { focused: true, found: true, alone: true } }

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: space[20], minHeight: 200, alignItems: "flex-start" },
  button: { width: size.iconButton },
})
