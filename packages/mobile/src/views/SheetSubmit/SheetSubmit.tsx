import { StyleSheet, View } from "react-native"
import { Button, space, Text } from "@obsidion/mobile-ds"

export interface SheetSubmitProps {
  submit: string
  /** Off until the step holds something that can go. */
  ready: boolean
  /** The step is being checked, such as while its fee is priced: the button spins while it stays off. */
  busy?: boolean
  onSubmit(): void
  /** Under the button, unless `footnoteFirst`. */
  footnote?: string
  /** Puts the footnote over the button, to be read before the tap, such as a withdrawal's fees. */
  footnoteFirst?: boolean
}

/** The end of a sheet's step: the button that goes on, and the line over or under it. */
export function SheetSubmit({
  submit,
  ready,
  busy,
  onSubmit,
  footnote,
  footnoteFirst,
}: SheetSubmitProps) {
  const line = footnote && (
    <Text variant="fine" tone="secondary" align="center">
      {footnote}
    </Text>
  )
  return (
    <View style={styles.submit}>
      {footnoteFirst && line}
      <Button title={submit} isDisabled={!ready} busy={busy} onPress={onSubmit} />
      {!footnoteFirst && line}
    </View>
  )
}

const styles = StyleSheet.create({ submit: { gap: space[12] } })
