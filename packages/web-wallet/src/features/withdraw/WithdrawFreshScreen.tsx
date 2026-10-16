import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { getAddress, isAddress, type Address } from "viem"
import { Icon } from "@obsidion/web-ds"
import { fireEvent } from "../../lib/analytics"
import { l1AddressUrl } from "../../ui/detailRows"
import { useBack } from "../../ui/hooks"
import { Warning } from "../../ui/Warning"
import { FRESH_ADDRESS_VERDICT_COPY, useFreshAddressVerdict } from "./freshAddressCheck"
import { WithdrawFreshModal } from "./WithdrawFreshModal"

export type VerdictKind = keyof typeof FRESH_ADDRESS_VERDICT_COPY

/** The verdict card for a destination: advice on the address, never a block. */
export function VerdictCard({ kind, address }: { kind: VerdictKind; address: Address }) {
  const copy = FRESH_ADDRESS_VERDICT_COPY[kind]
  const explorer = l1AddressUrl(address)
  return (
    <Warning title={copy.title} tone={copy.tone}>
      <p>{copy.body}</p>
      {explorer && (
        <p>
          Want to check the address's onchain history?{" "}
          <a className="ww-send-to__link" href={explorer} target="_blank" rel="noreferrer">
            Open Etherscan <Icon name="share-box" size={12} />
          </a>
        </p>
      )}
    </Warning>
  )
}

/** Destination fields for the fresh-address withdrawal sheet. */
export function WithdrawFreshScreen() {
  const [recipient, setRecipient] = useState("")
  const [walletName, setWalletName] = useState("")
  const navigate = useNavigate()
  const back = useBack("/withdraw")

  const parsed = isAddress(recipient) ? getAddress(recipient) : null
  const verdict = useFreshAddressVerdict(parsed)

  useEffect(() => {
    fireEvent("withdraw_opened", { method: "fresh" })
  }, [])

  const paste = () =>
    navigator.clipboard
      .readText()
      .then((text) => setRecipient(text.trim()))
      .catch(() => {})

  return (
    <WithdrawFreshModal
      recipient={parsed}
      walletName={walletName.trim() || undefined}
      onClose={back}
      onDone={() => navigate("/")}
      entryFields={
        <div className="ww-deposit__fields">
          <label className="ww-withdraw__field zkm-type-body-med">
            <span>Paste your fresh address</span>
            <span className="ww-withdraw__box">
              <input
                className="zkm-type-input"
                placeholder="0x"
                spellCheck={false}
                data-autofocus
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
                <button
                  type="button"
                  className="zkm-btn-reset zkm-type-button-secondary ww-withdraw__paste"
                  onClick={paste}
                >
                  Paste <Icon name="copy" size={12} />
                </button>
              )}
            </span>
            {verdict.kind === "checking" && <span>Checking address history…</span>}
          </label>
          {parsed && verdict.kind !== "idle" && verdict.kind !== "checking" && (
            <VerdictCard kind={verdict.kind} address={parsed} />
          )}
          <label className="ww-withdraw__field zkm-type-body-med">
            <span>Name this address (optional)</span>
            <span className="ww-withdraw__box">
              <input
                className="zkm-type-input"
                placeholder="e.g. Ghost in mempool"
                value={walletName}
                onChange={(e) => setWalletName(e.target.value)}
              />
            </span>
          </label>
        </div>
      }
    />
  )
}
