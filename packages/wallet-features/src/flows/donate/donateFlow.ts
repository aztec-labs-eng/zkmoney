/** The donate page's flows: the visitor's amount and log-in choice, and an account's donation. */
import { bestEffort, toFailure } from "@obsidion/core/errors"
import {
  memoryStore,
  type AddressScreener,
  type OperationRecord,
  type PlatformErrors,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { nextOperationId, type DonationLink } from "@obsidion/sdk"
import failed from "../../donate/donateFailure.copy"
import { otherAtomic, otherText } from "../../donate/donationAmounts"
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

/** What the visitor's flow reads from the latest render. */
export interface DonateChoiceInputs {
  limits: DonateLimits
}

/** What an account's flow reads from the latest render. */
export interface DonateInputs extends DonateChoiceInputs {
  link: DonationLink
  screener: AddressScreener
}

/** The session a donation runs in: a withdrawal's, with its signing window. */
export type DonateSession = WithdrawSession & { auth: DonateFlowDeps["auth"] }

/** The donation's commands from the session it runs in. */
export function donateFlowDeps(
  session: DonateSession,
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

/** The state both flows hold, and the amount commands both offer. Nothing changes once aborted. */
function donateChoice(initial: DonateState, decimals: number) {
  const state = memoryStore<DonateState>(initial)
  let ended: AbortSignal | undefined
  const dispatch = (event: DonateEvent) => {
    if (!ended?.aborted) state.set(donateTransition(state.get(), event))
  }
  return {
    dispatch,
    get: () => state.get(),
    ended: () => !!ended?.aborted,
    commands: {
      state: state.readonly as ReadonlyStore<DonateState>,
      start(signal: AbortSignal) {
        ended = signal
      },
      preset(atomic: bigint) {
        dispatch({ type: "preset", atomic })
      },
      other(typed: string) {
        const text = otherText(typed)
        dispatch({ type: "other", text, atomic: otherAtomic(text, decimals) })
      },
      accept(accepted: boolean) {
        dispatch({ type: "accept", accepted })
      },
      close() {
        dispatch({ type: "close" })
      },
    },
  }
}

/** A visitor's page: the amount, then the log-in or sign-up choice. It sends nothing. */
export function openDonateChoiceFlow(
  deps: Pick<DonateFlowDeps, "initial" | "decimals">,
  latest: () => DonateChoiceInputs,
) {
  const { dispatch, commands } = donateChoice(deps.initial, deps.decimals)
  return {
    ...commands,
    choose() {
      dispatch({ type: "choose", limits: latest().limits })
    },
  }
}

/** An account's page: the amount, the confirm sheet, then the withdrawal to the recipient. */
export function openDonateFlow(deps: DonateFlowDeps, latest: () => DonateInputs) {
  const { dispatch, get, ended, commands } = donateChoice(deps.initial, deps.decimals)
  return {
    ...commands,
    confirm() {
      dispatch({ type: "confirm", limits: latest().limits })
    },
    /** Burns the donation plus its fee: the passkey, then the sponsored withdrawal. */
    async submit() {
      const { link, limits, screener } = latest()
      const before = get()
      const burnAtomic = donationBurn(before, limits)
      dispatch({ type: "send", limits })
      const atomic = before.choice.atomic
      if (burnAtomic === undefined || atomic === undefined || get() === before) return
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
        if (!ended())
          deps.errors.report(e, "donate:submit", { title: failed.title, message: failed.body })
        dispatch({ type: "failed", failure: { code: toFailure(e).code } })
      } finally {
        deps.auth.endSigning(window)
      }
    },
  }
}

export type DonateChoiceFlow = ReturnType<typeof openDonateChoiceFlow>
export type DonateFlow = ReturnType<typeof openDonateFlow>
