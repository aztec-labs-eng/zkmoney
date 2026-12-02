/** The exit modal's flow: one exit from the registration's sign-in to its hash, and the sign-in it ends when the modal goes. */
import type { Address, Hex } from "viem"
import { isPasskeyRefusal } from "@obsidion/core/errors"
import {
  canManualRegistrationSweep,
  memoryStore,
  serviceStatus,
  sipaSweepAllowed,
  WalletError,
  type L1ExitStage,
  type PasskeyAttempt,
  type PasskeyRefusalState,
  type PlatformErrors,
  type RecoveryReason,
  type Session,
  type SipaDeposit,
  type SipaFundingToken,
  type WalletPrompt,
  type WalletPromptToken,
  isSweepRefusal,
  registrationRecordForSipa,
  lapTimer,
} from "@obsidion/front-core/headless"
import { actionFailed } from "../../failureCode"
import type { AskRules } from "../../registration/registrationAsk"
import copy from "../../deposit/DepositExitModal/DepositExitModal.copy"
import { isGateCancelled, type AttemptGate } from "../identity/ceremonyGate"
import {
  reusePasskeyAccount,
  type AdoptedSession,
  type CeremonyAuth,
  type SignInDeps,
  type SignInScope,
} from "../identity/passkeyAccount"
import {
  manualRegistrationSweep,
  type RegistrationSweepSession,
} from "../registration/registrationSweep"
import { selfSweep, type SelfSweepOptions } from "../sipa/selfSweep"
import { recoverDeposit, type RecoverySession } from "./sipaRecovery"

/** Which exit the user is running. */
export type ExitAction = "sweep" | "recover"

export interface DepositExitState {
  phase: "form" | "working" | "done"
  action: ExitAction
  stage?: L1ExitStage
  /** The desktop helper's page, while the browser approves the exit. */
  submitUrl?: string
  /** What the registration's sweep is doing before it reaches the wallet. */
  notice?: string
  txHash?: Hex
  /** Why the last exit sent nothing: the wallet still holds a request, or the sweep was refused. */
  refused?: Error
  /** A passkey policy refused the registration's sign-in. */
  refusal?: PasskeyRefusalState
  /** A recovery was started, so a sweep a later read clears is not offered over it. */
  recovering: boolean
  /** A sheet opened for recovery offers the sweep too, now that a read cleared what held it. */
  revealed: boolean
}

export type DepositExitEvent =
  | { type: "run"; action: ExitAction }
  | { type: "progress"; progress: Pick<DepositExitState, "stage" | "submitUrl" | "notice"> }
  | { type: "done"; hash: Hex }
  /** Back to the form, saying why when the exit was refused. */
  | { type: "stopped"; refused?: Error; refusal?: PasskeyRefusalState }
  /** The sheet stopped waiting on the wallet, which still holds the request. */
  | { type: "back" }
  /** A read found nothing holding the sweep. */
  | { type: "cleared" }

export function depositExitTransition(s: DepositExitState, e: DepositExitEvent): DepositExitState {
  switch (e.type) {
    case "run": {
      const recovering = s.recovering || e.action === "recover"
      return { phase: "working", action: e.action, recovering, revealed: s.revealed }
    }
    case "progress":
      return { ...s, ...e.progress }
    case "done":
      return { ...s, phase: "done", txHash: e.hash }
    case "stopped":
      return { ...s, phase: "form", refused: e.refused, refusal: e.refusal ?? s.refusal }
    case "back":
      return { ...s, phase: "form", stage: undefined }
    case "cleared":
      return s.phase !== "form" || s.recovering || s.revealed ? s : { ...s, revealed: true }
  }
}

export interface DepositExitInputs {
  /** A paid address is set, screened and on the right chain. */
  ready: boolean
  /** The address a helper page pays; a connected wallet pays its own account. */
  destination?: Address
  from?: Hex
  stranded?: SipaFundingToken
  reason: RecoveryReason | null
  /** A sweep could land but for capacity: the sheet offers it once a read clears that. */
  sweepable: boolean
  /** The deposit funds a registration, as the sheet read it. */
  registered: boolean
  gate: AttemptGate
  cancelGate: () => void
  onRecovered?: (hash: Hex) => void
  onClose: () => void
}

/** The exits the modal runs, and the registration's sign-in. */
export const depositExits = {
  recover: recoverDeposit,
  sweep: selfSweep,
  registrationSweep: manualRegistrationSweep,
  signIn: reusePasskeyAccount,
}

/** What the sheet says beside the action when an exit was refused. */
export const refusedNote = (refused: Error, errors: Pick<PlatformErrors, "message">) =>
  refused instanceof WalletError && refused.code === "wallet.promptOpen"
    ? copy.walletPromptOpen
    : errors.message(refused)

/** The session the exits run in: what each exit reads of it and of its page, and the page's wallet prompt. */
export type ExitSession = Session &
  RecoverySession &
  SelfSweepOptions["session"] &
  RegistrationSweepSession & { page: { walletPrompt: WalletPrompt } }

/** The scope the registration's sign-in runs over: the session's auth, which asserts the passkey. */
export type ExitSignInScope = SignInScope & { auth: CeremonyAuth }

export interface DepositExitDeps {
  session: ExitSession
  record: SipaDeposit
  /** The exit the sheet opens on. */
  action: ExitAction
  exits: typeof depositExits
  /** This build's registration asks, which the registration's sweep reads a re-issued claim against. */
  rules: AskRules
  /** What the registration's sign-in takes of the session; the front builds it, as it commits the key. */
  signInDeps(session: ExitSession): SignInDeps<AdoptedSession, ExitSignInScope>
}

export function openDepositExitFlow(
  { session, record, action, exits, rules, signInDeps }: DepositExitDeps,
  latest: () => DepositExitInputs,
) {
  const { walletPrompt: prompt, platform } = session.page
  const observer = session.sipaProcessingObserver
  const state = memoryStore<DepositExitState>({
    phase: "form",
    action,
    recovering: false,
    revealed: false,
  })
  const dispatch = (event: DepositExitEvent) => state.set(depositExitTransition(state.get(), event))
  let attempt: PasskeyAttempt | undefined
  let op: AbortController | undefined

  // One passkey assertion recovers the keys the registration sweep re-derives and signs with.
  // The registration is read again here: the detection tick can settle it (swept, failed_taken)
  // while the sheet is open, and a stale record would sign a doomed sweep.
  const registrationSweep = async (
    opts: Omit<Parameters<typeof exits.registrationSweep>[2], "keys" | "onNotice" | "rules">,
  ) => {
    if (serviceStatus(session.wallet.get()) !== "ready") throw new WalletError("wallet.notReady")
    const wallet = await session.wallet.ready()
    const reg = registrationRecordForSipa(session.registrations, record.sipaAddress)
    if (!reg || !canManualRegistrationSweep(reg)) throw new WalletError("deposit.registrationMoved")
    op?.abort()
    op = new AbortController()
    const { signal } = op
    attempt = platform.passkey.passkeyTelemetry.begin({ ceremony: "unlock", flow: "deposit" })
    const signIn = signInDeps(session)
    const keys = await attempt.run((scope) =>
      exits.signIn(wallet, signIn, reg.l2Address, undefined, latest().gate, signal, scope),
    )
    // The page is reloading: nothing settles before it goes.
    if (platform.session.reloadIfSessionSwitched(session, reg.l2Address))
      return new Promise<never>(() => {})
    const onNotice = (notice: string) => dispatch({ type: "progress", progress: { notice } })
    return exits.registrationSweep(session, reg, { keys, ...opts, onNotice, rules })
  }

  const reveal = () => {
    const live = observer?.stateFor(record.sipaAddress)
    if (latest().sweepable && live && sipaSweepAllowed(live)) dispatch({ type: "cleared" })
  }

  async function run(next: ExitAction) {
    const inputs = latest()
    if (!inputs.ready) return
    if (prompt.openElsewhere())
      return dispatch({ type: "stopped", refused: new WalletError("wallet.promptOpen") })
    dispatch({ type: "run", action: next })
    const elapsed = lapTimer(session.page.now)
    let request: WalletPromptToken | undefined
    const opts = {
      session,
      destination: inputs.destination,
      from: inputs.from,
      onHelperOpened: (submitUrl: string) =>
        dispatch({ type: "progress", progress: { submitUrl } }),
      // Confirming means the wallet answered; the slot frees before the receipt lands.
      onStage: (stage: L1ExitStage) => {
        dispatch({ type: "progress", progress: { stage } })
        if (stage === "confirming") prompt.settle(request)
      },
      stranded: inputs.stranded,
    }
    try {
      request = prompt.begin()
      const hash =
        next === "recover"
          ? await exits.recover(record, opts)
          : registrationRecordForSipa(session.registrations, record.sipaAddress)
          ? await registrationSweep(opts)
          : await exits.sweep(record, opts)
      dispatch({ type: "done", hash })
      // Reason and timing only — the paid address is as identifying as the deposit address.
      if (next === "recover") {
        latest().onRecovered?.(hash)
        platform.telemetry.event("deposit_recovered", {
          duration_ms: elapsed(),
          reason: inputs.reason ?? "stuck",
        })
      } else {
        const reason = inputs.registered ? "registration" : "stuck"
        platform.telemetry.event("deposit_self_swept", { duration_ms: elapsed(), reason })
      }
    } catch (e) {
      if (e instanceof WalletError && e.code === "wallet.promptOpen")
        return dispatch({ type: "stopped", refused: e })
      dispatch({ type: "stopped" })
      if (prompt.cancelled(request)) return
      if (isGateCancelled(e) || platform.passkey.isCancelled(e) || platform.l1Wallet.isRejection(e))
        return
      const sweep = next === "sweep"
      actionFailed(platform.telemetry.event, sweep ? "deposit:self-sweep" : "deposit:recover", e)
      if (e instanceof WalletError && isPasskeyRefusal(e.code))
        return dispatch({
          type: "stopped",
          refusal: { name: e.code, message: platform.errors.message(e) },
        })
      if (isSweepRefusal(e)) return dispatch({ type: "stopped", refused: e })
      const scope = !sweep
        ? "deposit:recovery"
        : inputs.registered
        ? "registration:sweep"
        : "deposit:sweep"
      if (e instanceof WalletError && e.code === "deposit.alreadySwept") latest().onClose()
      platform.errors.report(e, scope, { title: sweep ? copy.errors.sweep : copy.errors.recovery })
    } finally {
      prompt.settle(request)
    }
  }

  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      reveal()
      const offs = [state.subscribe(reveal), observer?.states.subscribe(reveal)]
      // Leaving the sheet ends a registration sign-in wherever it is, prompt or held key, before it
      // sweeps, and closes the passkey attempt it was reported as.
      signal.addEventListener("abort", () => {
        for (const off of offs) off?.()
        attempt?.unmounted()
        latest().cancelGate()
        op?.abort()
      })
    },
    run,
    /** Back to the form; the request the wallet still holds is handled when it answers. */
    cancelPrompt() {
      prompt.cancel()
      dispatch({ type: "back" })
    },
    /** The user's cancel at the phone steps: the sign-in behind them ends too. */
    cancelSignIn() {
      attempt?.userCancelled()
      latest().cancelGate()
    },
  }
}
