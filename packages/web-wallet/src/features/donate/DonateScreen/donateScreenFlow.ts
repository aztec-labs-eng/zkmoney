import { memoryStore, type AddressScreener, type Session } from "@obsidion/front-core"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import type { DonationLink } from "@obsidion/sdk"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { showReportableError } from "../../../errors/errorModal"
import {
  submitSponsoredWithdrawal,
  type WithdrawStage,
} from "@obsidion/wallet-features/engine/withdraw/withdrawGateway"
import {
  chosenDollars,
  dollarsAtomic,
  donateTransition,
  type DonateEvent,
  type DonateState,
} from "./donateTransition"

export interface DonateFlowDeps {
  initial: DonateState
  /** Sends the donation as a sponsored withdrawal to the link's recipient. */
  send(
    link: DonationLink,
    burnAtomic: bigint,
    screener: AddressScreener,
    onStage: (stage: WithdrawStage) => void,
  ): Promise<unknown>
  auth: { beginSigning(): AbortController; endSigning(window: AbortController): void }
  cancelled(err: unknown): boolean
}

/** What the flow reads from the latest render. */
export interface DonateInputs {
  link: DonationLink
  /** The network fee the burn pays on top of the donation; undefined until priced. */
  feeAtomic: bigint | undefined
  screener: AddressScreener
}

/** The donation's commands from the session it runs in. */
export function donateFlowDeps(session: Session, initial: DonateState): DonateFlowDeps {
  return {
    initial,
    send: (link, burnAtomic, screener, onStage) =>
      submitSponsoredWithdrawal(
        { screener, session },
        link.recipient,
        burnAtomic,
        onStage,
        link.title,
      ),
    auth: session.auth,
    cancelled: flowCancelled(session.page.platform),
  }
}

/** The donate page's flow: the amount, the confirm sheet, then the withdrawal to the recipient. */
export function openDonateFlow(deps: DonateFlowDeps, latest: () => DonateInputs) {
  const state = memoryStore<DonateState>(deps.initial)
  const s = () => state.get()
  const dispatch = (event: DonateEvent) => state.set(donateTransition(s(), event))

  return {
    state: state.readonly,
    start() {},
    preset(dollars: number) {
      dispatch({ type: "preset", dollars })
    },
    other(text: string) {
      dispatch({ type: "other", text })
    },
    confirm() {
      if (chosenDollars(s().choice) !== undefined) dispatch({ type: "confirm" })
    },
    close() {
      dispatch({ type: "close" })
    },
    retry() {
      dispatch({ type: "retry" })
    },
    /** Burns the donation plus its fee: the passkey, then the sponsored withdrawal. */
    async submit() {
      const { link, feeAtomic, screener } = latest()
      const dollars = chosenDollars(s().choice)
      if (dollars === undefined || feeAtomic === undefined || s().stage) return
      const window = deps.auth.beginSigning()
      dispatch({ type: "staged", stage: "building" })
      try {
        await deps.send(link, dollarsAtomic(dollars) + feeAtomic, screener, (stage) =>
          dispatch({ type: "staged", stage }),
        )
        dispatch({ type: "donated", dollars })
      } catch (e) {
        if (isPasskeyCancelled(e) || deps.cancelled(e)) {
          dispatch({ type: "cancelled" })
          return
        }
        showReportableError(e, "donate:submit")
        dispatch({ type: "failed" })
      } finally {
        deps.auth.endSigning(window)
      }
    },
  }
}

export type DonateFlow = ReturnType<typeof openDonateFlow>
