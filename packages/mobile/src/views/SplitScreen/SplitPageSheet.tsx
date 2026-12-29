import type { EngineSplitPage, EngineSplitShareRow } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState } from "react"
import { StyleSheet, View } from "react-native"
import { Announced, Button, DetailRows, Sheet, SheetHead, Text, space } from "@obsidion/mobile-ds"
import errors from "@obsidion/wallet-features/errorCatalog.copy"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { splitFailureWords } from "../../logic/splits/splits"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { copy as txCopy } from "../TxDetailSheet/TxDetailSheet.copy"

/** The confirm sheet's words for a share a payer says they paid another way. */
function confirmBody(row: EngineSplitShareRow): string {
  const values = { name: row.title, amount: row.amount }
  const { method } = row
  if (!method) return fill(copy.confirmBodyAnotherWay, values)
  return fill(method.kind === "bank" ? copy.confirmBody : copy.confirmBodyApp, {
    ...values,
    method: method.inline,
  })
}

const sheetFailure = (page: EngineSplitPage, kind: "confirm" | "cancel", line: string) =>
  page.failed?.kind === kind
    ? splitFailureWords(page.failed, line, failureCopy, errors["contact.unregistered"])
    : undefined

/**
 * The sheet over a split's page, which the page holds: a payment made another way to confirm, or
 * the split to cancel. A saved cancel leaves the page while its publish goes on, as the web's.
 */
export function SplitPageSheet({
  engine,
  page,
  sheet,
}: {
  engine: EngineClient
  page: EngineSplitPage
  sheet: NonNullable<EngineSplitPage["sheet"]>
}) {
  // Kept while the sheet shows: a confirmed or paid share leaves `owing` before the sheet closes,
  // and iOS can't present another sheet after one that unmounts while it shows.
  const [row] = useState(() =>
    sheet.kind === "confirm" ? page.owing.find((r) => r.share === sheet.share) : undefined,
  )
  const busy = page.busy
  const actingRef = useRef(false)
  const runOnce = async (action: "cancel" | "confirm") => {
    if (actingRef.current) return
    actingRef.current = true
    try {
      await engine.request("splitPageAction", { action })
    } finally {
      actingRef.current = false
    }
  }
  // A share paid before the sheet could show has nothing to confirm, and an open sheet holds back.
  const nothing = sheet.kind === "confirm" && !row && !busy
  useEffect(() => {
    if (nothing) void engine.request("splitPageAction", { action: "closeSheet" })
  }, [engine, nothing])
  const close = busy
    ? undefined
    : () => void engine.request("splitPageAction", { action: "closeSheet" })
  const pair = (secondary: string, primary: string, danger: boolean, onPrimary: () => void) => (
    <View style={styles.buttons}>
      <View style={styles.half}>
        <Button
          buttonStyle="secondary"
          title={secondary}
          isDisabled={busy}
          onPress={() => close?.()}
        />
      </View>
      <View style={styles.half}>
        <Button
          {...(danger && { buttonStyle: "danger" as const })}
          title={primary}
          busy={busy}
          onPress={onPrimary}
        />
      </View>
    </View>
  )
  if (sheet.kind === "cancel") {
    const failed = sheetFailure(page, "cancel", copy.cancelFailed)
    return (
      <Sheet onClose={close}>
        <SheetHead title={txCopy.cancelRequest.title} />
        <Text tone="secondary" align="center">
          {txCopy.cancelRequest.warning}
        </Text>
        {failed && <Announced tone="bad">{failed}</Announced>}
        {pair(
          txCopy.cancelRequest.keep,
          txCopy.cancelRequest.cancel,
          true,
          () => void runOnce("cancel"),
        )}
      </Sheet>
    )
  }
  if (!row) return null
  const failed = sheetFailure(page, "confirm", copy.confirmFailed)
  return (
    <Sheet onClose={close}>
      <SheetHead title={copy.confirmTitle} />
      <Text tone="secondary">{confirmBody(row)}</Text>
      <DetailRows
        rows={[
          [copy.from, row.title],
          [copy.amount, row.amount],
          ...(row.method ? [[copy.paidInto, row.method.account] as const] : []),
        ]}
      />
      {failed && <Announced tone="bad">{failed}</Announced>}
      {pair(copy.notYet, copy.yesArrived, false, () => void runOnce("confirm"))}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
})
