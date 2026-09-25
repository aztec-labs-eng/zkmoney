import { useEffect, useState } from "react"
import { useLocation } from "react-router-dom"
import { getAddress, isAddress, type Address } from "viem"
import { GradientText, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { fireEvent } from "../../lib/analytics"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import {
  FRESH_ADDRESS_VERDICT_COPY,
  addressExplorerUrl,
  useFreshAddressVerdict,
  type FreshAddressVerdict,
} from "./freshAddressCheck"
import { WithdrawFreshModal } from "./WithdrawFreshModal"
import "./WithdrawFreshScreen.css"

type SettledVerdict = Exclude<FreshAddressVerdict, { kind: "idle" | "checking" }>

const TONE_ICON = {
  success: "shield-check",
  warning: "alert-circle",
  error: "alert-triangle",
} as const

/** The verdict card under the paste field: advice on the address, never a block. */
function VerdictCard({ verdict, address }: { verdict: SettledVerdict; address: Address }) {
  const copy = FRESH_ADDRESS_VERDICT_COPY[verdict.kind]
  const explorer = addressExplorerUrl(address)
  return (
    <div
      className={`ww-withdraw-fresh__verdict ww-withdraw-fresh__verdict--${copy.tone}`}
      role="status"
    >
      <span className="ww-withdraw-fresh__verdict-head">
        <Icon name={TONE_ICON[copy.tone]} size={18} />
        <b>{copy.title}</b>
      </span>
      <p>{copy.body}</p>
      {explorer && (
        <p>
          Want to check the address's onchain history?{" "}
          <a href={explorer} target="_blank" rel="noreferrer">
            Open Etherscan <Icon name="share-box" size={12} />
          </a>
        </p>
      )}
    </div>
  )
}

/**
 * Fresh-address withdrawal: paste a fresh L1 address, read its verdict, name it if wanted, then
 * fund it and add gas in two burns through `WithdrawFreshModal`. There is no connected-wallet
 * pick here: a connected wallet has history.
 */
export function WithdrawFreshScreen() {
  const location = useLocation()
  // Prefill from "Send remaining funds"; the form's own isAddress gate validates it.
  const prefill = (location.state ?? {}) as { recipient?: string; alias?: string }
  const [recipient, setRecipient] = useState(prefill.recipient ?? "")
  const [walletName, setWalletName] = useState(prefill.alias ?? "")
  const [amountOpen, setAmountOpen] = useState(false)

  const parsed = isAddress(recipient) ? getAddress(recipient) : null
  const verdict = useFreshAddressVerdict(recipient)
  const {
    verdict: screening,
    cleared: recipientCleared,
    rescreen,
  } = useScreenedAddress(parsed, "withdraw", { debounceMs: 300 })

  useEffect(() => {
    fireEvent("withdraw_opened")
  }, [])

  const paste = () =>
    navigator.clipboard
      .readText()
      .then((text) => setRecipient(text.trim()))
      .catch(() => {})

  return (
    <div className="ww-panel ww-deposit ww-withdraw ww-withdraw-fresh">
      <div className="ww-deposit__stealth">
        <GradientText size={24} weight={700}>
          Withdraw
        </GradientText>

        <div className="ww-deposit__fields">
          <label className="ww-withdraw__field">
            <span>Paste your fresh address</span>
            <span className="ww-withdraw__box">
              <input
                placeholder="0x"
                spellCheck={false}
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
              />
              {recipient ? (
                <button
                  type="button"
                  className="zkm-btn-reset ww-withdraw__clear"
                  aria-label="Clear address"
                  onClick={() => setRecipient("")}
                >
                  <Icon name="x" size={12} />
                </button>
              ) : (
                <button type="button" className="zkm-btn-reset ww-withdraw__paste" onClick={paste}>
                  Paste <Icon name="copy" size={12} />
                </button>
              )}
            </span>
            {verdict.kind === "checking" && (
              <span className="ww-withdraw-fresh__help">Checking address history…</span>
            )}
          </label>
          {parsed && verdict.kind !== "idle" && verdict.kind !== "checking" && (
            <VerdictCard verdict={verdict} address={parsed} />
          )}
          {parsed && !recipientCleared && (
            <ScreeningNotice
              verdict={screening}
              checkingCopy="Checking address…"
              blockedFallback="This address can't receive withdrawals."
              errorCopy="Couldn't verify this address."
              onRetry={rescreen}
            />
          )}
          <label className="ww-withdraw__field">
            <span>Name this address (optional)</span>
            <span className="ww-withdraw__box">
              <input
                placeholder="e.g. Ghost in mempool"
                value={walletName}
                onChange={(e) => setWalletName(e.target.value)}
              />
            </span>
          </label>
          <PrimaryGradientButton
            title="Continue"
            isDisabled={!parsed || !recipientCleared}
            onClick={() => setAmountOpen(true)}
            style={{ width: "100%", height: 48 }}
          />
        </div>
      </div>

      {amountOpen && parsed && (
        <WithdrawFreshModal
          recipient={parsed}
          walletName={walletName.trim() || undefined}
          onClose={() => setAmountOpen(false)}
          onDone={() => {
            setAmountOpen(false)
            setRecipient("")
            setWalletName("")
          }}
        />
      )}
    </div>
  )
}
