import { useEffect, useReducer, useRef } from "react"
import type { Hex } from "viem"
import { useAccountContext } from "@obsidion/front-core"
import { GradientSpinner, Icon } from "@obsidion/web-ds"
import { isWalletRejection, useL1Wallet } from "../deposit/l1Wallet"
import { claimPastUser, PastUserAlreadyUsedError } from "./pastUserClaim"
import {
  pastUserReducer,
  pastUserRows,
  type PastUserRow,
  type PastUserState,
} from "./pastUserCheck"
import { NotPastUserError, signPastUserMessage } from "./pastUserProver"

function errorCopy(err: unknown): string {
  if (err instanceof PastUserAlreadyUsedError) return "This address was already used"
  if (err instanceof NotPastUserError) return "This wallet has not used zk.money before"
  if (isWalletRejection(err)) return "The wallet did not sign the message"
  return "The check did not finish. Try again."
}

function StepIcon({ status }: Pick<PastUserRow, "status">) {
  if (status === "active") return <GradientSpinner size={16} />
  if (status === "failed") return <Icon name="x-circle" size={16} color="var(--accent-pink)" />
  const color = status === "done" ? "var(--accent-green)" : "var(--text-secondary)"
  return <Icon name="check-circle" size={16} color={color} />
}

/** "Used zk.money before": the old wallet signs, this browser proves, account-service records it. */
export function PastUserRoute({
  selected,
  onSelect,
  onChange,
}: {
  selected: boolean
  onSelect: () => void
  onChange: (state: PastUserState) => void
}) {
  const { obsidionAccount } = useAccountContext()
  const wallet = useL1Wallet()
  const [state, dispatch] = useReducer(pastUserReducer, { step: "connect" })
  const awaitingWallet = useRef(false)

  const check = async (account: Hex) => {
    dispatch({ type: "connected", account })
    try {
      const signature = await signPastUserMessage(account)
      dispatch({ type: "signed" })
      if (!obsidionAccount) throw new Error("The wallet is still starting.")
      await claimPastUser(obsidionAccount, signature)
      dispatch({ type: "confirmed" })
    } catch (err) {
      dispatch({ type: "failed", error: errorCopy(err) })
    }
  }

  const start = () => {
    onSelect()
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

  useEffect(() => onChange(state), [state, onChange])

  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className="zkm-btn-reset ww-choose-name__route"
      onClick={start}
    >
      <span className="ww-choose-name__dot" />
      <span>Used zk.money before</span>
      <b>Free</b>
      {selected && (
        <span className="ww-choose-name__steps">
          {pastUserRows(state).map((row) => (
            <span key={row.label}>
              <StepIcon status={row.status} />
              {row.label}
              {row.detail && <small>{row.detail}</small>}
            </span>
          ))}
          {state.error && <span role="alert">{state.error}</span>}
        </span>
      )}
    </button>
  )
}
