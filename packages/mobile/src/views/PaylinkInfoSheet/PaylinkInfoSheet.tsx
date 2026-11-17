import { Image, StyleSheet, View } from "react-native"
import {
  art,
  Button,
  NumberedStepRow,
  Sheet,
  SheetHead,
  size,
  space,
  StableText,
  type Variants,
} from "@obsidion/mobile-ds"
import { copy } from "./PaylinkInfoSheet.copy"

/** Which wording to show, without a voucher then with one: none while the page checks. */
export function shownVariant(voucher: boolean | undefined): number | undefined {
  return voucher === undefined ? undefined : Number(voucher)
}

/**
 * The web wallet's `PaylinkInfoModal`: what a paylink is, in three steps. Who can claim one
 * depends on whether it can carry a voucher, which the page may still be checking. The lines that
 * depend on it stay blank until it is known.
 */
export function PaylinkInfoSheet({ voucher, onClose }: { voucher?: boolean; onClose(): void }) {
  const shown = shownVariant(voucher)
  const { share, receive, takeBack } = copy.steps
  const steps: (readonly [string, string | Variants])[] = [
    share,
    [receive.title, { variants: receive.body, shown }],
    takeBack,
  ]
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title={copy.title}
        mark={
          <Image source={require("../../../assets/paylink-envelope.webp")} style={art.envelope} />
        }
        onClose={onClose}
      />
      <StableText
        tone="secondary"
        align="center"
        style={styles.lead}
        variants={copy.lead}
        shown={shown}
      />
      <View style={styles.steps}>
        {steps.map(([title, body], i) => (
          <NumberedStepRow key={title} index={i + 1} title={title} body={body} />
        ))}
      </View>
      <View style={styles.gotIt}>
        <Button buttonStyle="secondary" title={copy.gotIt} onPress={onClose} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  lead: { alignSelf: "center", maxWidth: size.readable },
  steps: { gap: space[16] },
  gotIt: { alignSelf: "center", width: size.compactButton },
})
