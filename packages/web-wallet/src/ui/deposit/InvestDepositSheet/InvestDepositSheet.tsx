import { useState } from "react"
import { useNavigate } from "react-router-dom"
import type { Address } from "viem"
import {
  isNativeEth,
  sipaSweepsReceived,
  targetEligibility,
  type DepositTokenOption,
  type SpotAsset,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { TextLink } from "@obsidion/web-ds"
import errorWords from "@obsidion/wallet-features/errorCatalog.copy"
import {
  buildErc20TransferUriWithoutAmount,
  buildEthTransferUriWithoutAmount,
} from "@obsidion/wallet-features/eip681"
import { useDepositArrivalMinutes } from "@obsidion/wallet-features/flows/deposit/useDepositArrivalMinutes"
import { useTargetCapacity } from "@obsidion/wallet-features/flows/deposit/useTargetCapacity"
import { openInvestDepositFlow } from "@obsidion/wallet-features/flows/deposit/investDepositFlow"
import { useDepositWatch } from "@obsidion/wallet-features/flows/sipa/useDepositWatch"
import {
  selectInvestDepositFunds,
  selectInvestDepositLimits,
  selectInvestDepositOutcome,
} from "@obsidion/wallet-features/flows/deposit/investDeposit"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { assetFigure } from "@obsidion/wallet-features/format"
import { useAnalytics } from "../../../lib/analytics"
import { useSession } from "../../../session/session"
import { fmt } from "../../../lib/fmt"
import { writeClipboard } from "../../parts/hooks"
import { useOpened, useScreenFlow } from "../../parts/useScreenFlow"
import {
  DepositAddressSheet,
  LimitsRow,
  type DepositSheetPhase,
} from "../DepositAddressSheet/DepositAddressSheet"
import { ACTIVITY_PATH } from "../../shell/navPaths"
import copy from "@obsidion/wallet-features/deposit/InvestDepositSheet/InvestDepositSheet.copy"

/**
 * An investing asset's deposit: the account's deposit address for `coin`, with the asset's limits
 * and fee in its own units, from the address's creation until the funds sent to it show in
 * Investments.
 */
export function InvestDepositSheet({
  asset,
  coin,
  onClose,
}: {
  asset: SpotAsset
  /** The coin the address asks for: the asset's token, or ether where the address wraps it. */
  coin: DepositTokenOption
  onClose: () => void
}) {
  const navigate = useNavigate()
  const analytics = useAnalytics()
  const session = useSession()
  const { page } = session
  const { l1Chain, l1ChainId } = page.config
  const token = asset.held.underlying as Address
  const symbol = assetSymbol(page.config.investCopy, asset.id)
  const units = (atomic: bigint) => assetFigure(atomic, asset.decimals, symbol)

  const accepted = [coin.address, token]
  useOpened(() => analytics.fireEvent("deposit_sheet_opened", { asset: asset.id }))
  const flow = useScreenFlow(undefined, () => openInvestDepositFlow(session, asset, accepted))
  const { funded } = useStore(flow.state)
  const handed = useStore(flow.handOut.state)
  const address = handed.address?.address as Address | undefined
  const [copied, setCopied] = useState(false)
  const [checking, setChecking] = useState(false)
  const [readError, setReadError] = useState(false)

  const quote = page.depositQuote(token, "deposit")
  const terms = useStore(quote)
  const facts = terms.status === "ready" ? terms.value : undefined
  const capacity = useTargetCapacity(session, { kind: "active", token })
  const eligibility = targetEligibility(capacity, { status: "unknown" }, useStore(page.wallClock))
  const limits = selectInvestDepositLimits(facts, eligibility)
  const minutes = useDepositArrivalMinutes(session)

  const watch = useDepositWatch(session, address ?? null)
  const funds = selectInvestDepositFunds(watch.record, asset, accepted)
  const outcome =
    funded === undefined ? undefined : selectInvestDepositOutcome(funded, funds, facts, limits)
  const landed = funded !== undefined && funds.credited > 0n && sipaSweepsReceived(watch.record)

  const phase: DepositSheetPhase =
    funded !== undefined ? "spotted" : !address ? "creating" : copied ? "waiting" : "ready"
  // Without the fee nothing may be sent: the sheet could not say what a deposit credits.
  const ready = !!address && facts !== undefined
  const checked = eligibility.kind === "amount-unknown"

  return (
    <DepositAddressSheet
      token={coin}
      tokenUnits
      chainId={l1ChainId}
      chainName={l1Chain.name}
      phase={phase}
      address={address}
      publishing={!!handed.address?.publishing}
      creatingNote={handed.capped ? errorWords["deposit.addressesPublishing"] : undefined}
      paymentUri={
        !ready
          ? undefined
          : isNativeEth(coin.address)
          ? buildEthTransferUriWithoutAmount({ chainId: l1ChainId, to: address })
          : buildErc20TransferUriWithoutAmount({
              token: coin.address,
              chainId: l1ChainId,
              to: address,
            })
      }
      canCopy={ready}
      copied={copied}
      onCopy={() => {
        if (address) void writeClipboard(address).then((ok) => ok && setCopied(true))
      }}
      balance={funds.held}
      lastReadAt={watch.readAt}
      checking={checking}
      readError={readError}
      onCheck={() => {
        setChecking(true)
        watch
          .read()
          .then(
            () => setReadError(false),
            () => setReadError(true),
          )
          .finally(() => setChecking(false))
      }}
      funded={funded}
      arriving={outcome?.arriving === undefined ? undefined : units(outcome.arriving)}
      problem={outcome?.problem}
      limitLabel={limits && units(limits.max)}
      arrived={landed ? units(funds.credited) : undefined}
      arrivalMinutes={minutes}
      limitNow={limits && units(limits.now ?? limits.max)}
      capacityNote={
        checked && eligibility.zero
          ? copy.capacityZero
          : eligibility.kind === "unavailable" || eligibility.kind === "unsupported"
          ? copy.capacityUnknown
          : undefined
      }
      limits={
        <>
          <LimitsRow
            label={copy.limits.max}
            value={limits ? units(limits.max) : copy.limits.pending}
            testId="invest-deposit-max"
          />
          <LimitsRow
            label={copy.limits.now}
            value={
              limits?.now !== undefined
                ? units(limits.now)
                : eligibility.kind === "checking"
                ? copy.limits.pending
                : copy.limits.unchecked
            }
            testId="invest-deposit-now"
          />
          <LimitsRow
            label={copy.limits.fee}
            value={
              facts
                ? units(facts.sweepFeeAtomic)
                : terms.status === "failed"
                ? copy.limits.unavailable
                : copy.limits.pending
            }
            testId="invest-deposit-fee"
            action={
              terms.status === "failed" && (
                <TextLink testId="invest-deposit-fee-retry" onClick={quote.refresh} inline>
                  {copy.limits.retry}
                </TextLink>
              )
            }
          />
          <LimitsRow
            label={copy.limits.arrival}
            value={
              minutes === undefined
                ? copy.limits.arrivalUnknown
                : fmt(copy.limits.arrivalMinutes, { minutes })
            }
          />
          <p className="ww-deposit-sheet__fine" data-testid="invest-deposit-note">
            {coin.symbol === symbol
              ? fmt(copy.direct, { coin: coin.symbol })
              : fmt(copy.wrapped, { coin: coin.symbol, symbol })}
          </p>
        </>
      }
      onOpenActivity={() => navigate(ACTIVITY_PATH)}
      onClose={onClose}
    />
  )
}
