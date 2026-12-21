import type { Meta, StoryObj } from "@storybook/react-native"
import { useRef } from "react"
import { ScrollView, StyleSheet, type ScrollViewInstance } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { action } from "storybook/actions"
import { PinnedHead, useHeadInset } from "./PinnedHead"
import { ScreenHeader } from "./ScreenHeader"
import { Text } from "./Text"
import { space } from "./tokens"

const LINES = Array.from({ length: 24 }, (_, i) => `Line ${i + 1} of the page`)

/** A pushed page whose content starts `offset` points down, so from iOS 26 it lies under the head. */
function Page({ offset }: { offset: number }) {
  const insets = useSafeAreaInsets()
  const scrollView = useRef<ScrollViewInstance>(null)
  const [headInset, onHeadInset] = useHeadInset()
  return (
    <PinnedHead scrollView={scrollView} onInset={onHeadInset}>
      <ScrollView
        ref={scrollView}
        contentOffset={{ x: 0, y: offset }}
        contentContainerStyle={[styles.page, { paddingTop: insets.top + headInset }]}
      >
        <ScreenHeader title="Activity" backLabel="Back" onBack={action("back")} />
        {LINES.map((line) => (
          <Text key={line}>{line}</Text>
        ))}
      </ScrollView>
    </PinnedHead>
  )
}

const meta = {
  title: "Navigation/PinnedHead",
  component: Page,
  parameters: { layout: "fullscreen" },
  args: { offset: 0 },
} satisfies Meta<typeof Page>

export default meta
type Story = StoryObj<typeof meta>

export const AtRest: Story = {}

export const Scrolled: Story = { args: { offset: 120 } }

const styles = StyleSheet.create({
  page: { gap: space[24], paddingHorizontal: space[16], paddingBottom: space[40] },
})
