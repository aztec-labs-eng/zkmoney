import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { ScrollView, StyleSheet, View } from "react-native"
import { Button } from "./Button"
import { Disc } from "./Disc"
import { ListRow } from "./ListRow"
import { SearchOverlay } from "./SearchOverlay"
import { size, space } from "./tokens"

function Search({ found }: { found: boolean }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState(found ? "alice" : "")
  return (
    <View>
      <Button title="Open the search" onPress={() => setOpen(true)} />
      <SearchOverlay
        open={open}
        value={query}
        onChangeText={setQuery}
        label="Search"
        placeholder="Search or send"
        hints={["send 10 to @alex", "request 20", "@alex", "last week", "hide balance"]}
        close={{ label: "Cancel", onPress: () => setOpen(false) }}
        clear={{ label: "Clear", onPress: () => setQuery("") }}
      >
        <ScrollView
          style={styles.scroll}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.results}
        >
          {query !== "" && (
            <ListRow
              size="large"
              leading={<Disc icon="person" tone="control" size={size.avatar} />}
              title="@alice"
              onPress={() => setOpen(false)}
            />
          )}
        </ScrollView>
      </SearchOverlay>
    </View>
  )
}

const meta = {
  title: "Navigation/SearchOverlay",
  component: Search,
  args: { found: false },
} satisfies Meta<typeof Search>

export default meta
type Story = StoryObj<typeof meta>

export const Empty: Story = {}

export const Found: Story = { args: { found: true } }

const styles = StyleSheet.create({ scroll: { flexGrow: 0 }, results: { gap: space[4] } })
