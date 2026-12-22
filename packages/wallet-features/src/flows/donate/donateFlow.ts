import { formatUnits } from "viem"
import { memoryStore } from "@obsidion/front-core/headless"
import type { DonationLink } from "@obsidion/sdk"
import { dollarsAtomic, wholeDollars } from "../../donate/donationAmounts"
import type { WithdrawStart } from "../withdraw/withdrawStart"
import {
  donateTransition,
  type DonateEvent,
  type DonateLimits,
  type DonateState,
} from "./donateTransition"

export function donationWithdraw(
  link: DonationLink,
  atomic: bigint,
  decimals: number,
  l1ChainId: number,
) {
  const recipient = { recipient: link.recipient, name: link.verified ? link.title : undefined }
  return {
    entry: { ...recipient, atAmount: true },
    history: ["amount", "review"],
    chosen: { ...recipient, unsaved: true, provenance: "donation-link" },
    chainId: l1ChainId,
    coin: "DAI",
    amount: formatUnits(atomic, decimals),
    side: "to",
    speed: "standard",
    donation: link.verified ? { verified: true, title: link.title } : { verified: false },
  } satisfies WithdrawStart
}

export function openDonateFlow(initial: DonateState, decimals: number, latest: () => DonateLimits) {
  const state = memoryStore<DonateState>(initial)
  const dispatch = (event: DonateEvent) => state.set(donateTransition(state.get(), event))
  return {
    state: state.readonly,
    start() {},
    preset(atomic: bigint) {
      dispatch({ type: "pick", choice: { kind: "preset", atomic } })
    },
    other(typed: string) {
      const text = typed.replace(/[^\d]/g, "").slice(0, 6)
      const dollars = wholeDollars(text)
      const atomic = dollars === undefined ? undefined : dollarsAtomic(dollars, decimals)
      dispatch({ type: "pick", choice: { kind: "other", text, atomic } })
    },
    accept(accepted: boolean) {
      dispatch({ type: "accept", accepted })
    },
    confirm() {
      dispatch({ type: "confirm", limits: latest() })
    },
    close() {
      dispatch({ type: "close" })
    },
  }
}
