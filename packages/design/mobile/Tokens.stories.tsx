import type { Meta, StoryObj } from "@storybook/react-native"
import { View } from "react-native"
import { Text, type TextVariant } from "./Text"
import { themedStyles, usePalette } from "./theme"
import { radius, space, type } from "./tokens"

function Colors() {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <View style={styles.grid}>
      {Object.entries(color).map(([name, value]) => (
        <View key={name} style={styles.swatch}>
          <View style={[styles.chip, { backgroundColor: value }]} />
          <Text variant="caption">{name}</Text>
          <Text variant="fine" tone="muted">
            {value}
          </Text>
        </View>
      ))}
    </View>
  )
}

function TypeScale() {
  const styles = useStyles()
  return (
    <View style={styles.scale}>
      {(Object.keys(type) as TextVariant[]).map((variant) => (
        <Text key={variant} variant={variant} numberOfLines={1}>
          {variant}
        </Text>
      ))}
    </View>
  )
}

const meta = {
  title: "Foundations/Tokens",
  component: Colors,
} satisfies Meta<typeof Colors>

export default meta
type Story = StoryObj<typeof meta>

export const Palette: Story = {}

export const Type: Story = { render: () => <TypeScale /> }

const useStyles = themedStyles(({ color }) => ({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space[12] },
  swatch: { width: 96, gap: space[2] },
  chip: {
    height: 40,
    borderRadius: radius[8],
    borderWidth: 1,
    borderColor: color.divider,
  },
  scale: { gap: space[8] },
}))
