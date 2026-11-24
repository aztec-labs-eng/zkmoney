/** The donate page's flow: the amount, Donate and its sheet, and an account's donation. */
import { bestEffort, toFailure } from "@obsidion/core/errors"
import {
  memoryStore,
  type AddressScreener,
  type OperationRecord,
  type PlatformErrors,
} from "@obsidion/front-core/headless"
import { nextOperationId, type DonationLink } from "@obsidion/sdk"
import failed from "../../donate/donateFailure.copy"
import { dollarsAtomic, wholeDollars } from "../../donate/donationAmounts"
import { flowCancelled } from "../../operations/flowCancelled"
import {
  submitSponsoredWithdrawal,
  type WithdrawSession,
  type WithdrawStage,
} from "../withdraw/withdrawGateway"
import {
  donateTransition,
  donationBurn,
  type DonateEvent,
  type DonateLimits,
  type DonateState,
} from "./donateTransition"

export interface DonateFlowDeps {
  initial: DonateState
  /** The withdrawal token's decimals, which Other's dollars are read in. */
  decimals: number
  /** Sends the donation as a sponsored withdrawal to the link's recipient, under `operationId`. */
  send(
    link: DonationLink,
    burnAtomic: bigint,
    screener: AddressScreener,
    onStage: (stage: WithdrawStage) => void,
    operationId: string,
  ): Promise<unknown>
  operationId(): string
  /** The send's operation, read once it rejects. */
  operation(operationId: string): Promise<Pick<OperationRecord, "txHash"> | undefined>
  auth: { beginSigning(): AbortController; endSigning(window: AbortController): void }
  cancelled(err: unknown): boolean
  errors: Pick<PlatformErrors, "report">
}

/** The donation's commands from the session it runs in: a withdrawal's, with its signing window. */
export function donateFlowDeps(
  session: WithdrawSession & { auth: DonateFlowDeps["auth"] },
  initial: DonateState,
  decimals: number,
): DonateFlowDeps {
  const { platform } = session.page
  return {
    initial,
    decimals,
    send: (link, burnAtomic, screener, onStage, operationId) =>
      submitSponsoredWithdrawal(
        { screener, session },
        link.recipient,
        burnAtomic,
        onStage,
        link.title,
        "DAI",
        undefined,
        0n,
        operationId,
      ),
    operationId: () => nextOperationId("withdraw"),
    operation: (operationId) => session.operations.get(operationId),
    auth: session.auth,
    cancelled: flowCancelled(platform),
    errors: platform.errors,
  }
}

/** A visitor's Donate opens the log-in choice; an account's opens the confirm sheet, which sends. */
export function openDonateFlow(
  deps: DonateFlowDeps,
  latest: () => { link: DonationLink; limits: DonateLimits; screener: AddressScreener },
) {
  const state = memoryStore<DonateState>(deps.initial)
  let ended: AbortSignal | undefined
  const dispatch = (event: DonateEvent) => {
    if (!ended?.aborted) state.set(donateTransition(state.get(), event))
  }
  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      ended = signal
    },
    preset(atomic: bigint) {
      dispatch({ type: "pick", choice: { kind: "preset", atomic } })
    },
    other(typed: string) {
      const text = typed.replace(/[^\d]/g, "").slice(0, 6)
      const dollars = wholeDollars(text)
      const atomic = dollars === undefined ? undefined : dollarsAtomic(dollars, deps.decimals)
      dispatch({ type: "pick", choice: { kind: "other", text, atomic } })
    },
    accept(accepted: boolean) {
      dispatch({ type: "accept", accepted })
    },
    confirm() {
      dispatch({ type: "confirm", limits: latest().limits })
    },
    close() {
      dispatch({ type: "close" })
    },
    /** Burns the donation plus its fee: the passkey, then the sponsored withdrawal. */
    async submit() {
      const { link, limits, screener } = latest()
      const before = state.get()
      const burnAtomic = donationBurn(before, limits)
      dispatch({ type: "send", limits })
      const atomic = before.choice.atomic
      if (burnAtomic === undefined || atomic === undefined || state.get() === before) return
      const operationId = deps.operationId()
      const window = deps.auth.beginSigning()
      try {
        await deps.send(
          link,
          burnAtomic,
          screener,
          (stage) => dispatch({ type: "staged", stage }),
          operationId,
        )
        dispatch({ type: "donated", atomic })
      } catch (e) {
        if (deps.cancelled(e)) return dispatch({ type: "cancelled" })
        // Once its hash is saved the chain decides: the operation carries it from here.
        const operation = await bestEffort("unknown", deps.operation(operationId))
        if (operation?.txHash !== undefined) return dispatch({ type: "donated", atomic })
        if (!ended?.aborted)
          deps.errors.report(e, "donate:submit", { title: failed.title, message: failed.body })
        dispatch({ type: "failed", failure: { code: toFailure(e).code } })
      } finally {
        deps.auth.endSigning(window)
      }
    },
  }
}
