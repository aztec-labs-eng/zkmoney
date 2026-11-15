import { StyleSheet, View } from "react-native"
import { Card, Disc, Divider, HintRow, ListRow, size, space, Text } from "./ds"
import { copy } from "./SendScreen.copy"

/** The Send page: a paylink, or someone the top bar's search finds. */
export function SendScreen({ onPaylink, onExplain }: { onPaylink(): void; onExplain(): void }) {
  return (
    <Card style={styles.panel}>
      <Text variant="title" align="center" accessibilityRole="header">
        {copy.title}
      </Text>
      <View style={styles.paylink}>
        <ListRow
          leading={<Disc icon="link" size={size.optionMark} />}
          title={copy.paylink}
          subtitle={copy.paylinkLine}
          accessibilityLabel={copy.paylink}
          accessibilityHint={copy.paylinkLine}
          onPress={onPaylink}
        />
        <HintRow label={copy.howto} action={copy.open} onPress={onExplain} />
      </View>
      <Divider label={copy.or} />
      <View style={styles.recent}>
        <Text variant="captionMed" tone="secondary">
          {copy.recent}
        </Text>
        <View style={styles.empty}>
          <Text variant="captionMed" tone="secondary">
            {copy.empty}
          </Text>
        </View>
      </View>
    </Card>
  )
}

const styles = StyleSheet.create({
  panel: {
    flex: 1,
    gap: space[24],
    paddingHorizontal: space[16],
    paddingTop: space[24],
    paddingBottom: space[40],
  },
  paylink: { gap: space[12] },
  recent: { gap: space[8] },
  empty: { minHeight: size.emptyList, justifyContent: "center" },
})
