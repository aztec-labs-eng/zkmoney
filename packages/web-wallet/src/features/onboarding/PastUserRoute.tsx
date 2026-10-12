import { useEffect, useReducer, useRef } from "react"
import type { Hex } from "viem"
import { useAccountContext } from "@obsidion/front-core"
import { GradientSpinner, Icon } from "@obsidion/web-ds"
import { shortAddr } from "../../ui/format"
import { isWalletRejection, useL1Wallet } from "../deposit/l1Wallet"
import {
  claimPastUser,
  grantPastUser,
  PastUserAlreadyUsedError,
  PastUserNameTakenError,
} from "./pastUserClaim"
import {
  pastUserReducer,
  pastUserRows,
  recallPastUser,
  rememberPastUser,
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

/**
 * "Used zk.money before": the old wallet signs, this browser proves, account-service records it.
 * With `onGrant` there is no account yet: the proof earns a grant for `grantName`, the tag chosen.
 */
export function PastUserRoute({
  selected,
  onSelect,
  onChange,
  grantName,
  onGrant,
}: {
  selected: boolean
  onSelect: () => void
  onChange: (state: PastUserState) => void
  /** The available tag the grant is for; null until one is typed. */
  grantName?: string | null
  onGrant?: (name: string, grantToken: string) => void
}) {
  const { obsidionAccount } = useAccountContext()
  const wallet = useL1Wallet()
  const owner = obsidionAccount?.getAddress().toString()
  const [state, dispatch] = useReducer(pastUserReducer, owner, recallPastUser)
  const awaitingWallet = useRef(false)

  const check = async (account: Hex) => {
    dispatch({ type: "connected", account })
    try {
      const signature = await signPastUserMessage(account)
      dispatch({ type: "signed" })
      if (onGrant) {
        if (!grantName) throw new Error("Choose an available name first.")
        onGrant(grantName, await grantPastUser(signature, grantName))
      } else {
        if (!obsidionAccount) throw new Error("The wallet is still starting.")
        await claimPastUser(obsidionAccount, signature)
      }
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

  useEffect(() => onChange(state), [state, onChange])
  useEffect(() => {
    if (owner) rememberPastUser(owner, state)
  }, [owner, state])

  const idle = state.step === "connect" && !wallet.connecting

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
          {pastUserRows(state).map((row, i) => (
            <span key={row.label}>
              <StepIcon status={idle && i === 0 ? "waiting" : row.status} />
              {row.label}
              {row.detail && <small>{row.detail}</small>}
              {(state.error ? row.status === "failed" : state.step === "connect" && i === 0) && (
                <button
                  type="button"
                  className="zkm-btn-reset zkm-pressable ww-deposit__pill ww-choose-name__connect"
                  disabled={wallet.connecting || (onGrant !== undefined && !grantName)}
                  onClick={start}
                >
                  {state.error
                    ? "Try again"
                    : wallet.account
                    ? `Use ${shortAddr(wallet.account)}`
                    : "Connect"}
                  <Icon name="chevron-right" size={14} color="var(--text-secondary)" />
                </button>
              )}
            </span>
          ))}
          {state.error && <span role="alert">{state.error}</span>}
        </span>
      )}
    </div>
  )
}
