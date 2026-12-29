import { StyleSheet, View } from "react-native"
import { Button, space, Text } from "@obsidion/mobile-ds"

export interface SheetSubmitProps {
  submit: string
  /** Off until the step holds something that can go. */
  ready: boolean
  /** The step is being checked, such as while its fee is priced: the button spins while it stays off. */
  busy?: boolean
  onSubmit(): void
  /** Under the button. */
  footnote?: string
}

/** The end of a sheet's step: the button that goes on, and the line under it. */
export function SheetSubmit({ submit, ready, busy, onSubmit, footnote }: SheetSubmitProps) {
  return (
    <View style={styles.submit}>
      <Button title={submit} isDisabled={!ready} busy={busy} onPress={onSubmit} />
      {footnote && (
        <Text variant="fine" tone="secondary" align="center">
          {footnote}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({ submit: { gap: space[12] } })
