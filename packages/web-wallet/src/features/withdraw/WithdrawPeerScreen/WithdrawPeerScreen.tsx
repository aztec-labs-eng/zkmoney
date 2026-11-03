import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { getAddress, isAddress, type Address } from "viem"
import {
  GradientText,
  Icon,
  NumberedStepRow,
  PrimaryGradientButton,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { fireEvent } from "../../../lib/analytics"
import { useBack } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { ScreeningNotice, useScreenedAddress } from "../../../ui/screening"
import { Warning } from "../../../ui/Warning"
import { PEER_SELL_URL } from "../../peer/peer"
import { WithdrawToWalletModal } from "../WithdrawToWalletModal/WithdrawToWalletModal"
import copy from "./WithdrawPeerScreen.copy"

/**
 * Withdrawal that funds a Peer sale, as a sheet over the method step: the user gets an Ethereum
 * address for USDC from Peer, pastes it, and `WithdrawToWalletModal` sends USDC there. Peer's
 * addresses are its own to rotate, so none is kept for next time.
 */
export function WithdrawPeerScreen() {
  const navigate = useNavigate()
  const close = useBack("/withdraw")
  const [query, setQuery] = useState("")
  const [chosen, setChosen] = useState<Address>()

  useEffect(() => {
    fireEvent("withdraw_opened", { method: "peer" })
  }, [])

  const raw = query.trim()
  const target = raw && isAddress(raw) ? getAddress(raw) : null
  const screened = useScreenedAddress(target, "withdraw", { debounceMs: 300 })

  const paste = () =>
    navigator.clipboard
      .readText()
      .then((text) => setQuery(text.trim()))
      .catch((err) => console.warn("[peer] clipboard read refused:", err))

  if (chosen) {
    return (
      <WithdrawToWalletModal
        recipient={chosen}
        walletName={copy.walletName}
        receiveAsset="USDC"
        receiveAssets={["USDC"]}
        assetNote={copy.assetNote}
        onClose={() => setChosen(undefined)}
        onDone={() => navigate("/")}
      />
    )
  }

  return (
    <Modal variant="bare" label={copy.title} className="ww-deposit-warning" onClose={close}>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={close} />
      </div>
      <div className="ww-sheet__title" style={{ gap: 10 }}>
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
        <small>{copy.subtitle}</small>
      </div>
      <div className="ww-fund__fields">
        <div className="ww-deposit__fields">
          {copy.steps.map((step, i) => (
            <NumberedStepRow key={step} index={i + 1}>
              {step}
            </NumberedStepRow>
          ))}
        </div>
        <a
          className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-withdraw__howto"
          href={PEER_SELL_URL}
          target="_blank"
          rel="noreferrer"
        >
          <span className="ww-deposit__connect-icon">
            <Icon name="bank" size={22} color="#fff" />
          </span>
          <span className="ww-deposit__connect-text">
            <b>{copy.openPeer}</b>
            <span>{copy.openPeerHint}</span>
          </span>
          <Icon name="share-box" size={16} color="var(--text-secondary)" />
        </a>
        <label className="ww-withdraw__field">
          <span>{copy.field}</span>
          <span className="ww-withdraw__box">
            <input
              aria-label={copy.field}
              placeholder={copy.placeholder}
              spellCheck={false}
              data-autofocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query ? (
              <button
                type="button"
                className="zkm-btn-reset ww-withdraw__clear"
                aria-label={copy.clear}
                onClick={() => setQuery("")}
              >
                <Icon name="x" size={12} />
              </button>
            ) : (
              <button type="button" className="zkm-btn-reset ww-withdraw__paste" onClick={paste}>
                {copy.paste} <Icon name="copy" size={12} />
              </button>
            )}
          </span>
        </label>
        {raw && !target && <span className="ww-pay__error">{copy.notAnAddress}</span>}
        <Warning title={copy.network.title} tone="warning" role="status">
          <p>{copy.network.body}</p>
        </Warning>
        {target && !screened.cleared && (
          <ScreeningNotice
            verdict={screened.verdict}
            checkingCopy={copy.screening.checking}
            blockedFallback={copy.screening.blocked}
            errorCopy={copy.screening.error}
            onRetry={screened.rescreen}
          />
        )}
      </div>
      <PrimaryGradientButton
        title={copy.continue}
        isDisabled={!target || !screened.cleared}
        onClick={() => target && setChosen(target)}
        style={{ width: "100%", height: 48 }}
      />
    </Modal>
  )
}
