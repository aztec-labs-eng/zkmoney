import { GradientText, Icon, TopNavIconButton } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { shortL1Addr } from "../../../ui/format"
import { Modal } from "../../../ui/Modal"
import { PEER_METHODS, peerBuyUrl, type PeerMethod } from "../peer"
import copy from "./PeerBuySheet.copy"

/**
 * The payment app for a Peer purchase into `recipient`, a one-time deposit address. Each choice
 * opens Peer's buy page with that app picked; `onOpen` then hands back to the address sheet to wait.
 */
export function PeerBuySheet({
  recipient,
  chainName,
  onOpen,
  onClose,
}: {
  /** Unset while the address is derived. */
  recipient?: string
  chainName: string
  onOpen: (method?: PeerMethod) => void
  onClose: () => void
}) {
  const returnUrl = window.location.origin
  const option = (method: PeerMethod | undefined, name: string, hint: string) => {
    const body = (
      <>
        <b>{name}</b>
        <small>{hint}</small>
      </>
    )
    return recipient ? (
      <a
        key={method?.id ?? "other"}
        className="zkm-btn-reset zkm-pressable ww-peer-method"
        href={peerBuyUrl({ recipient, returnUrl, method })}
        target="_blank"
        rel="noreferrer"
        data-testid={`peer-method-${method?.id ?? "other"}`}
        onClick={() => onOpen(method)}
      >
        {body}
      </a>
    ) : (
      <button
        key={method?.id ?? "other"}
        type="button"
        className="zkm-btn-reset ww-peer-method"
        disabled
      >
        {body}
      </button>
    )
  }

  return (
    <Modal variant="bare" label={copy.title} className="ww-deposit-warning" onClose={onClose}>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      <div className="ww-sheet__title" style={{ gap: 10 }}>
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
        <small>{copy.subtitle}</small>
      </div>
      <div className="ww-peer-methods" data-testid="peer-methods">
        {PEER_METHODS.map((m) => {
          const currencies = copy.hints[m.id] ?? ""
          return option(m, m.name, m.stake ? fmt(copy.stake, { currencies }) : currencies)
        })}
        {option(undefined, copy.other, copy.otherHint)}
      </div>
      <p className="ww-deposit__note" role="status">
        {recipient ? (
          <>
            <Icon name="lock" size={12} />{" "}
            {fmt(copy.recipient, { chain: chainName, address: shortL1Addr(recipient) })}
          </>
        ) : (
          copy.preparing
        )}
      </p>
      <p className="ww-deposit__note">{copy.stakeNote}</p>
    </Modal>
  )
}

/** The entry to a Peer purchase, on the coin picker and the address sheet. */
export function BuyWithCashRow({ disabled, onClick }: { disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-deposit__connect"
      data-testid="deposit-buy-with-cash"
      disabled={disabled}
      onClick={onClick}
    >
      <span className="ww-deposit__connect-icon">
        <Icon name="bank" size={22} color="#fff" />
      </span>
      <span className="ww-deposit__connect-text">
        <b>{copy.title}</b>
        <span>{copy.entryHint}</span>
      </span>
      <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
    </button>
  )
}
