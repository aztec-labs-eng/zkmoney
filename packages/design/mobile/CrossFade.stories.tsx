import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { ActivityRowSkeleton } from "./ActivityRowSkeleton"
import { Button } from "./Button"
import { CrossFade } from "./CrossFade"
import { RowGroup } from "./RowGroup"
import { Text } from "./Text"
import { space } from "./tokens"

/** Rows that arrive when asked, and leave again. */
function Rows() {
  const [ready, setReady] = useState(false)
  return (
    <View style={styles.page}>
      <Button
        buttonStyle="secondary"
        title={ready ? "Back to the skeleton" : "Read the rows"}
        onPress={() => setReady(!ready)}
      />
      <CrossFade
        ready={ready}
        placeholder={
          <RowGroup>
            <ActivityRowSkeleton rows={3} />
          </RowGroup>
        }
      >
        <View style={styles.list}>
          <Text>Paid @bo</Text>
          <Text>Received from @ada</Text>
          <Text>Paylink claimed</Text>
        </View>
      </CrossFade>
    </View>
  )
}

const meta = {
  title: "Status & Feedback/CrossFade",
  component: Rows,
} satisfies Meta<typeof Rows>

export default meta
type Story = StoryObj<typeof meta>

export const SkeletonToRows: Story = {}

const styles = StyleSheet.create({
  page: { gap: space[24] },
  list: { gap: space[8] },
})
