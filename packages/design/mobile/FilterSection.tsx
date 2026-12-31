import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { ChipRow } from "./Chip"
import { Text } from "./Text"
import { space } from "./tokens"
import { themedStyles } from "./theme"

export interface FilterSectionProps {
  label: string
  /** The section's `Chip`s. */
  children: ReactNode
  /** Under the chip it narrows, such as Savings' vaults: set in, with a line down its side. */
  nested?: boolean
}

/** One question of a sheet of filters: its label over its chips. */
export function FilterSection({ label, children, nested }: FilterSectionProps) {
  const styles = useStyles()
  return (
    <View style={[layout.section, nested && styles.nested]}>
      <Text variant="captionMed" tone="secondary" accessibilityRole="header">
        {label}
      </Text>
      <ChipRow>{children}</ChipRow>
    </View>
  )
}

const layout = StyleSheet.create({ section: { gap: space[10] } })

const useStyles = themedStyles(({ color }) => ({
  nested: { paddingLeft: space[12], borderLeftWidth: 2, borderLeftColor: color.divider },
}))
