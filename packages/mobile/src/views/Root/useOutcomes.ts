import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import { useReducer, useState } from "react"
import type { WalletAccount } from "../../logic/engineClient/engineClient"
import type { Links, ShownLink } from "../../logic/links/links"
import { droppedOutcome, shownOutcome } from "../../logic/outcome/outcome"
import {
  droppedVoiceKey,
  failedKey,
  listedItem,
  retryOf,
  toldOnSheet,
  type EnginePayment,
} from "../../logic/payment/payment"
import type { Send } from "../../logic/payment/sends"
import type { Navigation } from "./useNavigation"

const NO_KEYS: ReadonlySet<string> = new Set()

export type Outcomes = ReturnType<typeof useOutcomes>

interface Options {
  account: WalletAccount | undefined
  payment: EnginePayment | undefined
  sent: Send | undefined
  claiming: ShownLink | undefined
  links: Links
  nav: Navigation
}

/**
 * How the last payments ended: the outcome each sheet shows, what Try again does with it, and which
 * outcomes the person already left.
 */
export function useOutcomes({ account, payment, sent, claiming, links, nav }: Options) {
  const { pageSheet, detail, investWithdrawing, openSheet, openDetail, closePay, open } = nav
  /**
   * The failed payments whose outcome the person left, by `failedKey`: their red tile goes, Paper's
   * M1.4. A restart rebuilds no payment that ended before it.
   */
  const [seen, see] = useReducer(
    (keys: ReadonlySet<string>, key: string | undefined) =>
      !key || keys.has(key) ? keys : new Set(keys).add(key),
    NO_KEYS,
  )
  /** The dropped payment whose outcome the person left, by `droppedVoiceKey`, until it goes. */
  const [leftDrop, setLeftDrop] = useState<string>()
  /** Claims the paylink again, for a claim that failed while the page still holds its link. */
  const claimAgain = claiming?.carried
    ? () => links.show({ ...claiming, carried: undefined })
    : undefined
  const l1Wallets = account?.contacts?.l1Wallets
  const outcomeOf = (opened: ActivityItem | "payment") => {
    const shown = shownOutcome(
      opened,
      payment,
      account?.activity,
      account?.savings?.lines,
      Date.now(),
      l1Wallets,
    )
    // A claim claims again only while the page still holds its paylink.
    return shown?.retry?.kind !== "claim" || claimAgain
      ? shown
      : { outcome: shown.outcome, ...(shown.failure && { failure: shown.failure }) }
  }
  // The failed payment's outcome follows the payment, and goes once another payment replaces it.
  const lastOutcome = outcomeOf("payment")
  const openOutcome = lastOutcome && (() => openSheet({ kind: "outcome" }))
  const sendOutcome = pageSheet?.kind === "outcome" ? lastOutcome : undefined
  const dropped = account?.dropped
  // A later drop of the same payment gets its tile again.
  if (!dropped && leftDrop) setLeftDrop(undefined)
  const lostOutcome = dropped && droppedOutcome(dropped, l1Wallets)
  // The dropped payment's outcome goes once the app asks for the next payment.
  const droppedSheet = pageSheet?.kind === "dropped" ? lostOutcome : undefined
  const listedRow = payment && listedItem(payment, account?.activity)
  /**
   * The failed payment a held one waited on: its row's sheet once Activity lists it, else its
   * outcome, else Wallet.
   */
  const viewLastPayment = () => {
    if (listedRow) return openDetail(listedRow)
    if (openOutcome) return openOutcome()
    closePay()
    open("wallet")
  }
  const sendRetry = sendOutcome?.retry
  const droppedRetry = dropped && retryOf(dropped)
  // The sheet follows its item as the page updates it.
  const opened =
    detail && (account?.activity?.items.find(({ id }) => id === detail.item.id) ?? detail.item)
  const openedOutcome = opened && outcomeOf(opened)
  // The outcome on screen of the failed payment's own failure, or of the dropped one.
  const shownFailure = sendOutcome || openedOutcome?.failure ? failedKey(payment) : undefined
  const shownDrop = droppedSheet ? droppedVoiceKey(dropped) : undefined
  /** Leaves an outcome by Close or Try again: Wallet's red tile on what it showed goes. */
  const leavingOutcome =
    <A extends unknown[]>(act: (...args: A) => void) =>
    (...args: A) => {
      see(shownFailure)
      if (shownDrop) setLeftDrop(shownDrop)
      act(...args)
    }
  const withdrawAskedAt = investWithdrawing && sent?.step === "asked" ? sent.at : undefined
  const toldPayment = toldOnSheet(payment, withdrawAskedAt, seen) ? undefined : payment

  return {
    seen,
    see,
    leftDrop,
    claimAgain,
    openOutcome,
    sendOutcome,
    sendRetry,
    dropped,
    lostOutcome,
    droppedSheet,
    droppedRetry,
    listedRow,
    viewLastPayment,
    opened,
    openedOutcome,
    leavingOutcome,
    toldPayment,
  }
}
