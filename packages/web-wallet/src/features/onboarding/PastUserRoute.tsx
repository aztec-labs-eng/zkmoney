import { useEffect, useReducer, useRef, useSyncExternalStore, type ReactNode } from "react"
import type { Hex } from "viem"
import { useAccountContext } from "@obsidion/front-core"
import { GradientSpinner, Icon } from "@obsidion/web-ds"
import { shortAddr } from "../../ui/format"
import { isWalletRejection, useL1Wallet } from "../deposit/l1Wallet"
import {
  claimPastUser,
  PastUserAlreadyUsedError,
  PastUserNameTakenError,
  provePastUserForGrant,
} from "./pastUserClaim"
import {
  loadPastUserVerified,
  pastUserReducer,
  pastUserRows,
  recallPastUser,
  rememberPastUser,
  savePastUserVerified,
  subscribePastUserVerified,
  type PastUserRow,
  type PastUserState,
} from "./pastUserCheck"
import { NotPastUserError, signPastUserMessage } from "./pastUserProver"

function errorCopy(err: unknown): string {
  if (err instanceof PastUserAlreadyUsedError) return "This address was already used"
  if (err instanceof PastUserNameTakenError) return err.message
  if (err instanceof NotPastUserError) return "This wallet has not used zk.money before"
  if (isWalletRejection(err)) return "The wallet did not sign the message"
  return "The check did not finish. Try again."
}

function StepIcon({ status }: Pick<PastUserRow, "status">) {
  if (status === "active") return <GradientSpinner size={16} />
  if (status === "failed") return <Icon name="x-circle" size={16} color="var(--accent-pink)" />
  if (status === "waiting") return <span className="ww-choose-name__pending" />
  return <Icon name="check-circle" size={16} color="var(--accent-green)" />
}

/** The tab's past-user verification from before any passkey, if one ran. */
export function usePastUserVerified() {
  return useSyncExternalStore(subscribePastUserVerified, loadPastUserVerified)
}

/**
 * "Used zk.money before": the old wallet signs, this browser proves. With an account, account-service
 * records it for that account. Before one, the owner-less proof is kept for the tag the user picks next.
 */
export function usePastUserCheck() {
  const { obsidionAccount } = useAccountContext()
  const wallet = useL1Wallet()
  const owner = obsidionAccount?.getAddress().toString()
  const [state, dispatch] = useReducer(pastUserReducer, owner, (owner): PastUserState => {
    if (owner) return recallPastUser(owner)
    const verified = loadPastUserVerified()
    return verified ? { step: "confirmed", account: verified.account } : { step: "connect" }
  })
  const awaitingWallet = useRef(false)

  const check = async (account: Hex) => {
    dispatch({ type: "connected", account })
    try {
      const signature = await signPastUserMessage(account)
      dispatch({ type: "signed" })
      if (obsidionAccount) await claimPastUser(obsidionAccount, signature)
      else savePastUserVerified({ account, ...(await provePastUserForGrant(signature)) })
      dispatch({ type: "confirmed" })
    } catch (err) {
      dispatch({ type: "failed", error: errorCopy(err) })
    }
  }

  const start = () => {
    if (state.step !== "connect" && !state.error) return
    if (wallet.account) return void check(wallet.account)
    awaitingWallet.current = true
    void wallet.connect()
  }

  useEffect(() => {
    if (!awaitingWallet.current || !wallet.account) return
    awaitingWallet.current = false
    void check(wallet.account)
  }, [wallet.account]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (owner) rememberPastUser(owner, state)
  }, [owner, state])

  return {
    state,
    start,
    connecting: wallet.connecting,
    idle: state.step === "connect" && !wallet.connecting,
    startLabel: state.error
      ? "Try again"
      : wallet.account
      ? `Use ${shortAddr(wallet.account)}`
      : "Connect",
  }
}

export type PastUserCheck = ReturnType<typeof usePastUserCheck>

/** The check's rows; `action` renders beside the row that waits on the user. */
export function PastUserSteps({ check, action }: { check: PastUserCheck; action?: ReactNode }) {
  const { state } = check
  return (
    <>
      {pastUserRows(state).map((row, i) => (
        <span key={row.label}>
          <StepIcon status={check.idle && i === 0 ? "waiting" : row.status} />
          {row.label}
          {row.detail && <small>{row.detail}</small>}
          {(state.error ? row.status === "failed" : state.step === "connect" && i === 0) && action}
        </span>
      ))}
      {state.error && <span role="alert">{state.error}</span>}
    </>
  )
}

/** "Used zk.money before" as a route card, for an account that already exists. */
export function PastUserRoute({
  selected,
  onSelect,
  onChange,
}: {
  selected: boolean
  onSelect: () => void
  onChange: (state: PastUserState) => void
}) {
  const check = usePastUserCheck()
  useEffect(() => onChange(check.state), [check.state, onChange])

  // A div, so the connect button can sit inside the card.
  return (
    <div
      role="radio"
      aria-checked={selected}
      tabIndex={0}
      className="zkm-btn-reset ww-choose-name__route"
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return
        e.preventDefault()
        onSelect()
      }}
    >
      <span className="ww-choose-name__dot" />
      <span>Used zk.money before</span>
      <b>Free</b>
      {selected && (
        <span className="ww-choose-name__steps">
          <PastUserSteps
            check={check}
            action={
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-deposit__pill ww-choose-name__connect"
                disabled={check.connecting}
                onClick={check.start}
              >
                {check.startLabel}
                <Icon name="chevron-right" size={14} color="var(--text-secondary)" />
              </button>
            }
          />
        </span>
      )}
    </div>
  )
}
