import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { Button } from "./Button"
import { PageStack } from "./PageStack"
import { ScreenHeader } from "./ScreenHeader"
import { space } from "./tokens"
import { Text } from "./Text"

const NAMES = ["Wallet", "Send", "Contacts", "Someone"]

function Stack({ depth, held }: { depth: number; held: boolean }) {
  const [open, setOpen] = useState(depth)
  const pages = NAMES.slice(0, open).map((name, i) => ({
    key: name,
    page: (
      <View style={styles.page}>
        {i > 0 && <ScreenHeader title={name} backLabel="Back" onBack={() => setOpen(i)} />}
        {i === 0 && <Text variant="page">{name}</Text>}
        <Text tone="secondary">
          {i > 0 && !held ? "Swipe from the left edge to go back." : "This page holds back."}
        </Text>
        {i + 1 < NAMES.length && (
          <Button title={`Open ${NAMES[i + 1]}`} onPress={() => setOpen(i + 2)} />
        )}
      </View>
    ),
  }))
  return <PageStack pages={pages} swipeBack={!held} onSwipedBack={() => setOpen((n) => n - 1)} />
}

const meta = {
  title: "Navigation/PageStack",
  component: Stack,
  parameters: { layout: "fullscreen" },
  args: { depth: 2, held: false },
} satisfies Meta<typeof Stack>

export default meta
type Story = StoryObj<typeof meta>

export const Opened: Story = {}

export const Root: Story = { args: { depth: 1 } }

export const Held: Story = { args: { held: true } }

const styles = StyleSheet.create({
  page: { flex: 1, gap: space[24], padding: space[24], paddingTop: space[40] },
})
