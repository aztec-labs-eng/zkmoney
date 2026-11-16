import { Image, StyleSheet, View } from "react-native"
import { art, Button, NumberedStepRow, Sheet, SheetHead, size, space, Text } from "../../ds"
import { copy } from "./PaylinkInfoSheet.copy"

/**
 * The web wallet's `PaylinkInfoModal`: what a paylink is, in three steps. Who can claim one
 * depends on whether it can carry a voucher, which the page may still be checking.
 */
export function PaylinkInfoSheet({ voucher, onClose }: { voucher?: boolean; onClose(): void }) {
  const wording = voucher ? "anyone" : "account"
  const { share, receive, takeBack } = copy.steps
  const steps = [share, [receive.title, receive[wording]], takeBack]
  return (
    <Sheet onClose={onClose}>
      <SheetHead
        title={copy.title}
        mark={
          <Image source={require("../../../assets/paylink-envelope.webp")} style={art.envelope} />
        }
        onClose={onClose}
      />
      <Text tone="secondary" align="center" style={styles.lead}>
        {copy.lead[wording]}
      </Text>
      <View style={styles.steps}>
        {steps.map(([title, body], i) => (
          <NumberedStepRow key={title} number={i + 1} title={title} body={body} />
        ))}
      </View>
      <View style={styles.gotIt}>
        <Button kind="secondary" label={copy.gotIt} onPress={onClose} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  lead: { alignSelf: "center", maxWidth: size.readable },
  steps: { gap: space[16] },
  gotIt: { alignSelf: "center", width: size.compactButton },
})
