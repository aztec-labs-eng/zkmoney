import type { RequestClaim } from "@obsidion/mobile-engine/protocol"
import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"
import { Button, DetailRows, SheetHead, space, Text } from "@obsidion/mobile-ds"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { fill } from "../../logic/fill/fill"

/**
 * Inside a sheet: asks the requester whether a payment made outside zk.money arrived, as the web's
 * `ConfirmShareModal` does for a split's share and a request link.
 */
export function ConfirmPayment({
  claim,
  claimed = true,
  busy,
  failure,
  onConfirm,
  onClose,
}: {
  claim: Omit<RequestClaim, "line"> & { line?: string }
  /** The payer said they paid. Otherwise the requester settles the share unasked. */
  claimed?: boolean
  busy: boolean
  /** Why the last confirm failed. */
  failure?: ReactNode
  onConfirm(): void
  onClose(): void
}) {
  const { title, amount, method } = claim
  return (
    <>
      <SheetHead title={claimed ? copy.confirmTitle : copy.markTitle} />
      <Text tone="secondary">{bodyOf(claim, claimed)}</Text>
      <DetailRows
        rows={[
          [copy.from, title],
          ...(amount ? [[copy.amount, amount] as const] : []),
          ...(method ? [[copy.paidInto, method.account] as const] : []),
        ]}
      />
      {failure}
      <View style={styles.buttons}>
        <View style={styles.half}>
          <Button buttonStyle="secondary" title={copy.notYet} isDisabled={busy} onPress={onClose} />
        </View>
        <View style={styles.half}>
          <Button
            title={claimed ? copy.yesArrived : copy.markPaid}
            busy={busy}
            onPress={onConfirm}
          />
        </View>
      </View>
    </>
  )
}

function bodyOf(
  { title, amount, line, method }: Parameters<typeof ConfirmPayment>[0]["claim"],
  claimed: boolean,
): string {
  // A link that takes any amount: what the payer said, which names no figure.
  if (!amount) return line ?? ""
  if (!claimed) return fill(copy.markBody, { amount })
  const values = { name: title, amount }
  if (!method) return fill(copy.confirmBodyAnotherWay, values)
  return fill(method.kind === "bank" ? copy.confirmBody : copy.confirmBodyApp, {
    ...values,
    method: method.inline,
  })
}

const styles = StyleSheet.create({
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
})
