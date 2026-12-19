import { useRef } from "react"
import { StyleSheet, View } from "react-native"
import { Button, Disc, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import { copy } from "./ConsentSheet.copy"

/**
 * The analytics ask, once, as the web wallet's consent dialog asks it: share usage data or don't.
 * Swiping the sheet away declines, as Esc does on the web, so the question never stays unanswered.
 */
export function ConsentSheet({ onAnswer }: { onAnswer(share: boolean): void }) {
  // The sheet answers once: iOS may report its dismissal after a button took it down.
  const answered = useRef(false)
  const answer = (share: boolean) => {
    if (answered.current) return
    answered.current = true
    onAnswer(share)
  }
  return (
    <Sheet onClose={() => answer(false)}>
      <SheetHead
        mark={<Disc icon="info" tone="control" size={size.sheetAvatar} />}
        title={copy.title}
        subtitle={copy.body}
      />
      <View style={styles.actions}>
        <Button title={copy.share} onPress={() => answer(true)} />
        <Button buttonStyle="secondary" title={copy.decline} onPress={() => answer(false)} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({ actions: { gap: space[12] } })
