import { useState } from "react"
import { bestEffort, type InvestLineFigures } from "@obsidion/front-core"
import { FactBox, Icon, PrimaryGradientButton, TextLink } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/withdraw/investWithdraw.copy"
import { useAnalytics } from "../../../lib/analytics"
import { fmt } from "../../../lib/fmt"
import { SponsoredActionNotice } from "../../allowance/SponsoredActionNotice"
import { OperationHandOff } from "../../operations/OperationHandOff/OperationHandOff"
import { decimalInput } from "../../parts/format"
import { L1AddressText } from "../../parts/L1AddressText"
import { FeeInfoButton } from "../../parts/FeeBreakdown/FeeBreakdown"
import { Modal } from "../../parts/Modal"
import { SheetHeader } from "../../parts/SheetHeader/SheetHeader"
import { useOpened } from "../../parts/useScreenFlow"
import { Warning } from "../../parts/Warning"
import { useInvestWithdraw } from "../../withdraw/useInvestWithdraw"

const PHASE_DEPTH = { form: 0, review: 1, working: 2 } as const

/**
 * An investing asset's withdrawal as ETH: the address it pays and the amount, a review of what the
 * network fee leaves, then the burn. The person leaves once the burn is with the chain, and
 * Activity follows it from there.
 */
export function InvestWithdrawSheet({
  line,
  onClose,
}: {
  line: InvestLineFigures
  onClose: () => void
}) {
  const analytics = useAnalytics()
  useOpened(() => analytics.fireEvent("withdraw_opened", { asset: line.asset.id }))
  const [address, setAddress] = useState("")
  const w = useInvestWithdraw({ line, address, onClose })
  const { symbol, units, figure, priced, amount, max, recipient, screened, screenFailed, quoted } =
    w
  const { flow } = w
  const { phase, requoted, busy, busyLabel, unsponsored, confirm, leave } = w
  const { addressLine, problemLine } = w
  const paste = () =>
    void bestEffort(
      "unknown",
      navigator.clipboard.readText().then((text) => setAddress(text.trim())),
    )
  const fee = { label: w.fee.label, value: w.fee.value }
  const receives = w.receives
  const dismiss = phase === "working" ? undefined : onClose

  return (
    <Modal
      variant="bare"
      label={fmt(copy.label, { symbol })}
      className={phase === "review" ? "ww-deposit-warning ww-sheet--detail" : "ww-deposit-warning"}
      step={phase}
      stepDepth={PHASE_DEPTH[phase]}
      onClose={dismiss}
    >
      {phase !== "working" && (
        <SheetHeader
          title={fmt(copy.title, { symbol })}
          onBack={phase === "review" && !busy ? flow.back : undefined}
          onClose={dismiss}
          backLabel={copy.back}
          closeLabel={copy.close}
        />
      )}

      {phase === "form" && (
        <>
          <div className="ww-fund__fields">
            <div className="ww-withdraw__field">
              <span>{copy.address.label}</span>
              <span className="ww-withdraw__box zkm-field-focus">
                <input
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  data-autofocus
                  aria-label={copy.address.field}
                  placeholder={copy.address.placeholder}
                  spellCheck={false}
                  data-testid="invest-withdraw-address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                />
                {address ? (
                  <button
                    type="button"
                    className="zkm-btn-reset ww-withdraw__clear"
                    aria-label={copy.address.clear}
                    onClick={() => setAddress("")}
                  >
                    <Icon name="x" size={12} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="zkm-btn-reset ww-withdraw__paste"
                    onClick={paste}
                  >
                    <Icon name="copy" size={12} />
                    {copy.address.paste}
                  </button>
                )}
              </span>
              {addressLine && (
                <span className="ww-fund__label" data-testid="invest-withdraw-address-note">
                  {addressLine}{" "}
                  {screenFailed && (
                    <TextLink onClick={screened.rescreen} inline>
                      {copy.address.retry}
                    </TextLink>
                  )}
                </span>
              )}
            </div>
            <span className="ww-fund__label ww-withdraw__amount-label">
              <span>{copy.amountLabel}</span>
              <span>
                {copy.available} <b data-testid="invest-withdraw-available">{figure(units)}</b>
              </span>
            </span>
            <label
              className="ww-deposit__input ww-fund__amount zkm-field-focus"
              data-testid="invest-withdraw-amount"
            >
              <span>
                <input
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-label={fmt(copy.amountField, { symbol })}
                  inputMode="decimal"
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => w.type(decimalInput(e.target.value))}
                />
                <small>{w.fromUsd ? fmt(copy.assetUsd, { symbol, usd: w.fromUsd }) : symbol}</small>
              </span>
              <span className="ww-withdraw__amount-side">
                <button
                  type="button"
                  className="zkm-btn-reset ww-withdraw__paste"
                  disabled={!max}
                  onClick={w.useMax}
                >
                  {copy.max}
                </button>
              </span>
            </label>
            {problemLine && (
              <span className="ww-pay__error" data-testid="invest-withdraw-problem">
                {problemLine}
              </span>
            )}
            <FactBox facts={[fee]} summary={[receives]} />
          </div>
          <PrimaryGradientButton
            title={copy.review}
            isDisabled={!quoted || w.checking}
            onClick={flow.review}
            style={{ width: "100%", height: 48 }}
          />
        </>
      )}

      {phase === "review" && (
        <>
          <div className="ww-fund__fields">
            <FactBox
              facts={[
                { label: copy.from, value: copy.invest },
                { label: copy.to, value: recipient && <L1AddressText address={recipient} /> },
                { label: copy.amount, value: priced(quoted?.amount) },
                {
                  ...fee,
                  info: w.fee.rows && (
                    <FeeInfoButton
                      rows={w.fee.rows}
                      total={w.fee.value}
                      testId="invest-withdraw-fee-info"
                    />
                  ),
                },
              ]}
              summary={[receives]}
            />
            {requoted && <Warning tone="warning" title={copy.requoted} />}
          </div>
          <SponsoredActionNotice reason={unsponsored} />
          <PrimaryGradientButton
            title={busy ? busyLabel : fmt(copy.confirm, { symbol })}
            isDisabled={!quoted || busy || !!unsponsored}
            onClick={() => void confirm()}
            style={{ width: "100%" }}
          />
        </>
      )}

      {phase === "working" && (
        <OperationHandOff onLeave={leave} title={fmt(copy.working, { symbol })} />
      )}
    </Modal>
  )
}
