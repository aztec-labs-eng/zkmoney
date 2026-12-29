import type { EngineSplitPage, SplitPageAction } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import {
  Announced,
  Button,
  GradientSpinner,
  NoteLine,
  Notice,
  ScreenHeader,
  space,
} from "@obsidion/mobile-ds"
import errors from "@obsidion/wallet-features/errorCatalog.copy"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { splitFailureWords } from "../../logic/splits/splits"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { SplitShareFooter } from "./SplitShareFooter"
import { SplitSharesCard } from "./SplitSharesCard"

export { SplitPageSheet } from "./SplitPageSheet"

interface Props {
  engine: EngineClient
  index: number
  /** The form just created it: Send again shows for each request that didn't reach its payer. */
  created?: boolean
  onBack(): void
}

/** The page's split, once it is the one asked for and its record is read. */
function usePage(engine: EngineClient, index: number): EngineSplitPage | undefined {
  const pages = engine.store("splitPage")
  const page = useSyncExternalStore(pages.subscribe, pages.get)
  return page?.index === index ? page : undefined
}

/**
 * A split's page, as the web's: who has paid and who still owes, the one link every payer opens,
 * Send again for a request that didn't reach its payer, and Confirm for a payment made another way.
 */
export function SplitScreen({ engine, index, created, onBack }: Props) {
  const view = usePage(engine, index)
  const page = view?.loaded ? view : undefined
  useEffect(() => {
    void engine.request("splitPageAction", {
      action: "open",
      index,
      ...(created && { created: true as const }),
    })
    return () => void engine.request("splitPageAction", { action: "close" })
  }, [engine, index, created])
  // The device holds no such split, or an active split was cancelled here: back to Activity.
  // An already-cancelled split opened from the bell stays on screen to show its cancelled notice.
  const missing = !!view?.missing
  const active = !!page && !page.cancelled
  const cancelled = !!page?.cancelled
  const wasActive = useRef(false)
  const left = useRef(false)
  const leave = useRef(onBack)
  leave.current = onBack
  useEffect(() => {
    if (active) wasActive.current = true
    if ((missing || (wasActive.current && cancelled)) && !left.current) {
      left.current = true
      leave.current()
    }
  }, [missing, active, cancelled])
  const act = (action: SplitPageAction) => void engine.request("splitPageAction", action)

  if (!page)
    return (
      <>
        <ScreenHeader title={copy.untitled} backLabel={copy.back} onBack={onBack} />
        <View style={styles.wait}>
          <GradientSpinner />
        </View>
      </>
    )
  const resendFailed =
    page.failed?.kind === "resend"
      ? splitFailureWords(page.failed, copy.notSent, failureCopy, errors["contact.unregistered"])
      : undefined
  return (
    <>
      <ScreenHeader title={page.note || copy.untitled} backLabel={copy.back} onBack={onBack} />
      <SplitSharesCard
        page={page}
        onConfirm={(share) => act({ action: "openConfirm", share })}
        onResend={(share) => act({ action: "resend", share })}
      />
      {resendFailed && <Announced tone="bad">{resendFailed}</Announced>}
      {page.cancelled ? (
        <Notice icon="info" title={copy.cancelled} />
      ) : page.everyonePaid ? (
        <View style={styles.foot}>
          <NoteLine icon="check" label={copy.fullyPaid} />
          <Button title={copy.done} onPress={onBack} />
        </View>
      ) : (
        <SplitShareFooter page={page} onCancel={() => act({ action: "openCancel" })} />
      )}
    </>
  )
}

const styles = StyleSheet.create({
  wait: { alignItems: "center", paddingVertical: space[40] },
  // The buttons sit at the foot of the page, as Request link's do.
  foot: { flexGrow: 1, justifyContent: "flex-end", gap: space[12] },
})
