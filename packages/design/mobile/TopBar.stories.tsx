import type { Meta, StoryObj } from "@storybook/react-native"
import { useMemo, useRef, useState } from "react"
import { Animated, StyleSheet, View, type ScrollViewInstance } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { action } from "storybook/actions"
import { RoundButton } from "./RoundButton"
import { SearchField } from "./SearchField"
import { Text } from "./Text"
import { layout, space } from "./tokens"
import { TopBar } from "./TopBar"

const LINES = Array.from({ length: 24 }, (_, i) => `Line ${i + 1} of the page under the bar`)

/** The bar over a page that starts `offset` points down, so its content lies under the bar. */
function Bar({ offset }: { offset: number }) {
  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)
  const insets = useSafeAreaInsets()
  const scroll = useMemo(() => new Animated.Value(offset), [offset])
  const scrollView = useRef<ScrollViewInstance>(null)
  return (
    <View style={styles.screen}>
      <Animated.ScrollView
        ref={scrollView}
        contentOffset={{ x: 0, y: offset }}
        scrollEventThrottle={16}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scroll } } }], {
          useNativeDriver: true,
        })}
        contentContainerStyle={[styles.page, { paddingTop: insets.top + layout.pageInset }]}
      >
        {LINES.map((line) => (
          <Text key={line}>{line}</Text>
        ))}
      </Animated.ScrollView>
      <TopBar scroll={scroll} scrollView={scrollView}>
        <SearchField
          value={query}
          onChangeText={setQuery}
          focused={focused}
          onFocusChange={setFocused}
          label="Search"
          placeholder="Search"
        />
        <RoundButton
          big
          tone="brand"
          icon="person"
          iconSize={24}
          label="Open menu"
          onPress={action("menu")}
        />
      </TopBar>
    </View>
  )
}

const meta = {
  title: "Navigation/TopBar",
  component: Bar,
  parameters: { layout: "fullscreen" },
  args: { offset: 0 },
} satisfies Meta<typeof Bar>

export default meta
type Story = StoryObj<typeof meta>

export const Clear: Story = {}

export const Scrolling: Story = { args: { offset: 4 } }

export const Scrolled: Story = { args: { offset: 40 } }

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { gap: space[16], paddingHorizontal: space[24], paddingBottom: space[40] },
})
