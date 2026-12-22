import { useMemo, useRef, useState } from "react"
import { formatUnits, getAddress, isAddress, parseUnits } from "viem"
import { bestEffort, type InvestLineFigures } from "@obsidion/front-core"
import { useLookup, useStore } from "@obsidion/front-core/react"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { FactBox, Icon, PrimaryGradientButton, TextLink } from "@obsidion/web-ds"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { unitsUsd } from "@obsidion/wallet-features/flows/invest/investView"
import {
  investWithdrawFee,
  investWithdrawMax,
  selectInvestWithdrawProblem,
  type InvestWithdrawRequest,
} from "@obsidion/wallet-features/flows/invest/investWithdraw"
import { openInvestWithdrawFlow } from "@obsidion/wallet-features/flows/invest/investWithdrawFlow"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { assetFigure } from "@obsidion/wallet-features/format"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { tipsOf } from "@obsidion/wallet-features/savings/moveFee"
import copy from "@obsidion/wallet-features/invest/InvestWithdrawSheet/InvestWithdrawSheet.copy"
import quoteCopy from "@obsidion/wallet-features/withdraw/withdrawQuote.copy"
import { useAnalytics } from "../../../lib/analytics"
import { fmt } from "../../../lib/fmt"
import { useOpenSession, useSession } from "../../../session/session"
import {
  SponsoredActionNotice,
  useSponsoredActionBlock,
} from "../../allowance/SponsoredActionNotice"
import { OperationHandOff } from "../../operations/OperationHandOff/OperationHandOff"
import { amountError, decimalInput } from "../../parts/format"
import { useProvingOutcome } from "../../parts/hooks"
import { L1AddressText } from "../../parts/L1AddressText"
import { Modal } from "../../parts/Modal"
import { useScreenedAddress } from "../../parts/screening"
import { SheetHeader } from "../../parts/SheetHeader/SheetHeader"
import { useOpened, useScreenFlow } from "../../parts/useScreenFlow"
import { Warning } from "../../parts/Warning"
import { RecipientPrivacy } from "./RecipientPrivacy/RecipientPrivacy"

const QUOTE_DEBOUNCE_MS = 400
const SCREEN_DEBOUNCE_MS = 300
const SCREEN_WAIT_MS = 5_000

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
  const session = useSession()
  const analytics = useAnalytics()
  const { asset, units } = line
  useOpened(() => analytics.fireEvent("withdraw_opened", { asset: asset.id }))
  const symbol = assetSymbol(session.page.config.investCopy, asset.id)
  const figure = (atomic: bigint | undefined) =>
    atomic === undefined ? copy.noFigure : assetFigure(atomic, asset.decimals, symbol)
  /** The figure beside its worth in dollars, once the asset's price is read. */
  const priced = (atomic: bigint | undefined) => {
    const usd = atomic === undefined ? undefined : unitsUsd(atomic, asset.decimals, line.price)
    return usd ? fmt(copy.priced, { amount: figure(atomic), usd }) : figure(atomic)
  }

  const [address, setAddress] = useState("")
  const [amount, setAmount] = useState("")
  const [maxed, setMaxed] = useState(false)
  const left = useRef(false)

  const typed = address.trim()
  const recipient = isAddress(typed) ? getAddress(typed) : null
  const screened = useScreenedAddress(recipient, {
    debounceMs: SCREEN_DEBOUNCE_MS,
    waitMs: SCREEN_WAIT_MS,
  })
  const screening = screened.verdict?.status
  const screenFailed = screening === "error" || (screening === "screening" && screened.late)

  const max = investWithdrawMax(units, asset.txAmountCap)
  // While Max stands the withdrawal takes every unit it may, to the last wei.
  if (maxed && max !== undefined && formatUnits(max, asset.decimals) !== amount)
    setAmount(formatUnits(max, asset.decimals))
  const typedError = amountError(amount, asset.decimals)
  const atomic = amount && !typedError ? parseUnits(amount, asset.decimals) : undefined
  const fits =
    atomic !== undefined && atomic > 0n && atomic <= (units ?? 0n) && atomic <= asset.txAmountCap
  const request = useMemo<InvestWithdrawRequest | undefined>(
    () =>
      recipient && screened.cleared && fits && atomic !== undefined
        ? { asset: asset.id, amount: atomic, recipient }
        : undefined,
    [asset.id, atomic, fits, recipient, screened.cleared],
  )
  const quote = useLookup(request, session.investWithdrawQuote, { delayMs: QUOTE_DEBOUNCE_MS })
  const quoted = quote.status === "answered" ? quote.value : undefined
  const problem = selectInvestWithdrawProblem(
    { amount: atomic, units, cap: asset.txAmountCap },
    quote,
    tipsOf,
  )

  const outcome = useProvingOutcome("withdraw")
  const flow = useScreenFlow(
    {
      screener: screened.screener,
      symbol,
      requote: quote.retry,
      cancelled: isPasskeyCancelled,
      failed: (error: unknown) => {
        actionFailed(analytics.fireEvent, "invest:withdraw", error)
        if (!left.current) session.page.platform.errors.report(error, "invest:withdraw")
      },
    },
    (latest) => openInvestWithdrawFlow(session, latest),
  )
  const { phase, requoted } = useStore(flow.state)
  const busy = useUserFlowActive(session)
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))
  const unsponsored = useSponsoredActionBlock(phase === "review")

  const confirm = async () => {
    if (!request || !quoted) return
    outcome.start("building")
    const sent = await flow.confirm(request, quoted)
    outcome.finish()
    if (sent && !left.current) onClose()
  }
  const leave = () => {
    left.current = true
    outcome.finish()
    onClose()
  }
  const paste = () =>
    void bestEffort(
      "unknown",
      navigator.clipboard.readText().then((text) => setAddress(text.trim())),
    )

  const addressLine =
    typed && !recipient
      ? copy.address.invalid
      : screening === "blocked"
      ? copy.address.blocked
      : screenFailed
      ? copy.address.unchecked
      : screening === "screening"
      ? copy.address.checking
      : undefined
  const problemLine =
    typedError ??
    (problem?.kind === "overspent"
      ? fmt(copy.overspent, { available: figure(units) })
      : problem?.kind === "limit"
      ? fmt(copy.limit, { limit: figure(asset.txAmountCap) })
      : problem?.kind === "fee"
      ? problem.fee === undefined
        ? copy.feeOverAmount
        : fmt(copy.feeNotCovered, { fee: figure(problem.fee) })
      : problem?.kind === "unquoted"
      ? copy.unquoted
      : undefined)
  const facts = [
    {
      label: copy.fee,
      value: priced(quoted && investWithdrawFee(quoted)),
      ...(quoted?.protocolFee
        ? { note: fmt(quoteCopy.protocolFee, { fee: priced(quoted.protocolFee) }) }
        : {}),
    },
    { label: copy.receives, value: priced(quoted?.receives) },
  ]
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
            {recipient && <RecipientPrivacy address={recipient} cleared={screened.cleared} />}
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
                  onChange={(e) => {
                    setMaxed(false)
                    setAmount(decimalInput(e.target.value))
                  }}
                />
                <small>{symbol}</small>
              </span>
              <span className="ww-withdraw__amount-side">
                <button
                  type="button"
                  className="zkm-btn-reset ww-withdraw__paste"
                  disabled={!max}
                  onClick={() => setMaxed(true)}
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
            <FactBox facts={[facts[0]!]} summary={[facts[1]!]} />
            <p className="ww-sheet__note">{copy.arrival}</p>
          </div>
          <PrimaryGradientButton
            title={copy.review}
            isDisabled={!quoted}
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
                facts[0]!,
              ]}
              summary={[facts[1]!]}
            />
            {requoted && <Warning tone="warning" title={copy.requoted} />}
            <p className="ww-sheet__note">{copy.arrival}</p>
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
