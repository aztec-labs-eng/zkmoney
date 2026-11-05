import { useState, type ReactNode } from "react"
import { GradientText, Icon, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { CornerButton } from "../../../ui/flow/CornerButton/CornerButton"
import { Modal } from "../../../ui/Modal"
import { PickerList } from "../../../ui/PickerList"
import { fmt } from "../../../lib/fmt"
import { CoinIcon } from "../DepositAddressSheet/DepositAddressSheet"
import type { DepositTokenOption } from "../../sipa/loadDepositFacts"
import copy from "./DepositCoinModal.copy"
import styles from "./DepositCoinModal.module.css"

/** The coin the user sends, picked before the address; "Select token" is its own step. */
export function DepositCoinModal({
  title,
  subtitle,
  coins = [],
  coinName = (coin) => coin.symbol,
  chainName,
  token,
  onPick = () => {},
  rows,
  note,
  footer,
  status,
  canContinue = false,
  onContinue = () => {},
  onClose,
}: {
  title: string
  subtitle?: string
  coins?: DepositTokenOption[]
  coinName?: (token: DepositTokenOption) => string
  chainName?: string
  /** Unset until the accepted tokens are read; `status` then says why. */
  token?: DepositTokenOption
  onPick?: (token: DepositTokenOption) => void
  /** The fee and minimum rows, where no step before this one showed them. */
  rows?: ReactNode
  note?: ReactNode
  footer?: ReactNode
  /** Why no coin can be picked yet; replaces the picker. */
  status?: ReactNode
  canContinue?: boolean
  onContinue?: () => void
  onClose: () => void
}) {
  const [picking, setPicking] = useState(false)
  const detail = (coin: DepositTokenOption) =>
    [coinName(coin), chainName].filter(Boolean).join(" · ")

  return (
    <Modal
      variant="bare"
      label={picking ? copy.selectToken : title}
      className="ww-deposit-warning ww-deposit-sheet"
      onClose={onClose}
    >
      {picking && (
        <div className="ww-deposit-warning__back">
          <CornerButton kind="back" onClick={() => setPicking(false)} />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <CornerButton kind="close" onClick={onClose} />
      </div>
      {picking && token ? (
        <>
          <GradientText size={20} weight={700}>
            {copy.selectToken}
          </GradientText>
          <PickerList
            searchLabel={copy.searchTokens}
            section={chainName ? fmt(copy.onlyOn, { chain: chainName }) : copy.tokens}
            selected={token.symbol}
            items={coins.map((coin) => ({
              id: coin.symbol,
              icon: <CoinIcon token={coin} size={32} badge={false} />,
              title: coinName(coin),
              tag: coin.symbol,
              detail: chainName,
            }))}
            onPick={(symbol) => {
              const coin = coins.find((c) => c.symbol === symbol)
              if (coin) onPick(coin)
              setPicking(false)
            }}
          />
        </>
      ) : (
        <>
          <div className="ww-deposit-sheet__head">
            <GradientText size={24} weight={700}>
              {title}
            </GradientText>
            {subtitle && <p>{subtitle}</p>}
          </div>
          {status ??
            (token && (
              <>
                <div className={styles.fields}>
                  <div className={styles.field}>
                    <span>{copy.whichCoin}</span>
                    <button
                      type="button"
                      className={`zkm-btn-reset ${styles.select}`}
                      data-testid="deposit-coin-select"
                      onClick={() => setPicking(true)}
                    >
                      <CoinIcon token={token} />
                      <span className="ww-deposit__coin-name">
                        {token.symbol}
                        <small>{detail(token)}</small>
                      </span>
                      <Icon name="chevron-down" size={16} />
                    </button>
                  </div>
                  {note && <p className={styles.note}>{note}</p>}
                  {rows && <div className={styles.rows}>{rows}</div>}
                </div>
                <PrimaryGradientButton
                  title={copy.continue}
                  testId="deposit-coin-continue"
                  isDisabled={!canContinue}
                  onClick={onContinue}
                  className="ww-deposit-sheet__cta"
                />
                {footer}
              </>
            ))}
        </>
      )}
    </Modal>
  )
}

/**
 * Stands in for the coin picker while the accepted tokens are read, or once a read failed: the screen names no
 * token, fee or limit before the table says what it accepts.
 */
export function DepositTokensStatus({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  return failed ? (
    <div className="ww-deposit__unresolved" role="alert" data-testid="deposit-tokens-failed">
      <b>{copy.tokensFailed}</b>
      <p>{copy.tokensFailedBody}</p>
      <div className="ww-deposit__unresolved-actions">
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__link"
          data-testid="deposit-tokens-retry"
          onClick={onRetry}
        >
          {copy.retry}
        </button>
      </div>
    </div>
  ) : (
    <p className="ww-deposit__note" role="status" data-testid="deposit-tokens-loading">
      <Spinner size={12} /> {copy.tokensLoading}
    </p>
  )
}
