import { GradientText, PrimaryGradientButton, TextLink } from "@obsidion/web-ds"
import { selectFeeNote } from "@obsidion/wallet-features/fees/feeNote"
import { displayDecimals } from "@obsidion/wallet-features/format"
import sheetCopy from "@obsidion/wallet-features/withdraw/investWithdraw.copy"
import copy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import { fmt } from "../../../../lib/fmt"
import { SponsoredActionNotice } from "../../../allowance/SponsoredActionNotice"
import { LocalPasskeyHint } from "../../../identity/LocalPasskeyHint/LocalPasskeyHint"
import type { InvestWithdrawal } from "../../useInvestWithdraw"
import { OperationHandOff } from "../../../operations/OperationHandOff/OperationHandOff"
import brandCopy from "../../../parts/brand/brand.copy"
import { CoinIcon } from "../../../parts/CoinIcon/CoinIcon"
import { DepositFact } from "../../../parts/DepositFact"
import { FeeInfoButton } from "../../../parts/FeeBreakdown/FeeBreakdown"
import { AmountStep } from "../../../parts/flow/AmountStep/AmountStep"
import { FlowCard } from "../../../parts/flow/FlowCard/FlowCard"
import { floorTo } from "../../../parts/format"
import { Hops, MoveReview } from "../../../parts/MoveReview/MoveReview"
import type { TransferAsset } from "../../../parts/TransferWidget/TransferWidget"
import { Warning } from "../../../parts/Warning"
import { receiveAssetIcon } from "../../withdrawAssetIcons/withdrawAssetIcons"
import { SpeedCards } from "../SpeedCards/SpeedCards"
import type { WithdrawalReceiveAsset } from "@obsidion/wallet-features/withdraw/withdrawAssets"
import type {
  SpeedChoice,
  SpeedOutcome,
} from "@obsidion/wallet-features/flows/withdraw/useSpeedChoice"
import type { WithdrawalEta } from "@obsidion/front-core/headless"
import { etaLabel } from "@obsidion/wallet-features/withdraw/withdrawalSpeed"

/** An investing asset's withdrawal offers Standard alone: no Faster offer, no tip. */
const STANDARD: SpeedChoice = {
  loading: false,
  speed: "standard",
  setSpeed: () => {},
  settled: false,
  held: false,
  pricedTip: 0n,
}
const UNTIPPED: SpeedOutcome = { proverTip: 0n }

/**
 * The withdraw flow's steps for an investing asset as From: its amount, with To its exit's coin on
 * the network picked for it, then the review and the burn of the asset's own withdrawal.
 */
export function InvestAssetSteps({
  withdrawal: w,
  coin,
  standardEta,
  from,
  fromWho,
  to,
  pill,
  network,
  onPickNetwork,
  onPickWho,
  onBack,
  onClose,
  className,
}: {
  withdrawal: InvestWithdrawal
  /** The coin the withdrawal lands as. */
  coin: WithdrawalReceiveAsset
  /** When a burn lands at Standard, from the burn timing, which no token changes. */
  standardEta?: WithdrawalEta
  /** The From chip, with the picker that switches back to Wallet. */
  from: TransferAsset
  /** Whose balance From is: the account's handle, as Wallet's amount says. */
  fromWho: string
  /** The recipient: its name or short address, and the full address. */
  to: { who: string; name: string; address: string }
  pill?: { name: string; address: string }
  network: { chainId: number; name: string }
  /** Opens the picker of the networks the withdrawal can land on. */
  onPickNetwork?: () => void
  onPickWho?: () => void
  /** Back from the amount, to the flow's step before it. */
  onBack?: () => void
  onClose: () => void
  className?: string
}) {
  const { symbol, quoted, phase } = w
  const coinIcon = { icon: receiveAssetIcon(coin) }
  const badge = { id: network.chainId, name: network.name }

  if (phase === "working") {
    return (
      <FlowCard label={copy.status.label} onClose={w.leave}>
        <OperationHandOff onLeave={w.leave} title={fmt(sheetCopy.working, { symbol })} />
      </FlowCard>
    )
  }

  if (phase === "review") {
    return (
      <FlowCard label={copy.title} onBack={w.busy ? undefined : w.flow.back} onClose={onClose}>
        <div className="ww-deposit-sheet__head ww-deposit-sheet__head--tight">
          <CoinIcon token={coinIcon} badge={badge} />
          <GradientText size={24} weight={700}>
            {fmt(sheetCopy.title, { symbol })}
          </GradientText>
        </div>
        <MoveReview
          to={to.name}
          toDetail={to.address}
          token={
            <Hops
              hops={[
                {
                  label: symbol,
                  icon: <img src={receiveAssetIcon("ETH")} alt="" width={16} height={16} />,
                },
                ...(coin === "ETH"
                  ? []
                  : [
                      {
                        label: coin,
                        icon: <img src={coinIcon.icon} alt="" width={16} height={16} />,
                      },
                    ]),
              ]}
            />
          }
          send={w.priced(quoted?.amount)}
          receive={w.receives.value}
          speed={
            <DepositFact label={copy.review.speedLabel}>
              <b>
                {standardEta
                  ? fmt(copy.review.speed, {
                      speed: copy.review.standard,
                      eta: etaLabel(standardEta.standardSeconds),
                    })
                  : copy.review.standard}
              </b>
            </DepositFact>
          }
          feeLabel={w.fee.label}
          fee={w.fee.value}
          feeInfo={
            w.fee.rows && (
              <FeeInfoButton rows={w.fee.rows} total={w.fee.value} testId="withdraw-fee-info" />
            )
          }
          total={w.priced(quoted?.amount)}
          network={{ hops: [brandCopy.name, network.name] }}
        />
        {w.requoted && <Warning tone="warning" title={sheetCopy.requoted} />}
        <SponsoredActionNotice reason={w.unsponsored} />
        <LocalPasskeyHint />
        <PrimaryGradientButton
          title={w.busy ? w.busyLabel : fmt(sheetCopy.confirm, { symbol })}
          testId="withdraw-confirm"
          isDisabled={!quoted || w.busy || !!w.unsponsored}
          onClick={() => void w.confirm()}
          className="ww-deposit-sheet__cta"
        />
      </FlowCard>
    )
  }

  return (
    <FlowCard label={copy.title} onBack={onBack} onClose={onClose} className={className}>
      <InvestAmount
        withdrawal={w}
        coin={coin}
        standardEta={standardEta}
        from={from}
        fromWho={fromWho}
        to={to}
        pill={pill}
        network={network}
        onPickNetwork={onPickNetwork}
        onPickWho={onPickWho}
      />
    </FlowCard>
  )
}

/**
 * An investing asset's amount step, without its card: the withdraw flow puts it in the card Wallet's
 * amount uses, so switching From updates the step in place.
 */
export function InvestAmount({
  withdrawal: w,
  coin,
  standardEta,
  from,
  fromWho,
  to,
  pill,
  network,
  onPickNetwork,
  onPickWho,
}: {
  withdrawal: InvestWithdrawal
  coin: WithdrawalReceiveAsset
  standardEta?: WithdrawalEta
  from: TransferAsset
  fromWho: string
  to: { who: string; name: string; address: string }
  pill?: { name: string; address: string }
  network: { chainId: number; name: string }
  /** Opens the picker of the networks the withdrawal can land on. */
  onPickNetwork?: () => void
  onPickWho?: () => void
}) {
  const { symbol, quoted } = w
  const coinIcon = { icon: receiveAssetIcon(coin) }
  const badge = { id: network.chainId, name: network.name }
  const errors = [w.addressLine, w.problemLine].filter((line): line is string => !!line)
  // A swap to USDC or USDT lands an estimate in another token: To shows it, and is not typed.
  const swapped = coin !== "ETH"
  return (
    <AmountStep
      title={copy.title}
      pill={pill}
      subtitle={fmt(copy.amount.subtitle, { name: to.who })}
      send={{
        who: fromWho,
        testId: "withdraw-from",
        inputTestId: "withdraw-amount",
        ariaLabel: fmt(sheetCopy.amountField, { symbol }),
        value:
          w.side === "from"
            ? w.amount
            : w.atomic === undefined || w.solving
            ? ""
            : floorTo(w.atomic, w.decimals, displayDecimals(symbol)),
        onChange: w.type,
        balance: { figure: w.figure(w.units), loading: w.units === undefined },
        max: { disabled: !w.max, onClick: w.useMax },
        asset: from,
      }}
      receive={{
        who: to.who,
        onPickWho,
        whoTestId: onPickWho ? "withdraw-change-wallet" : undefined,
        testId: "withdraw-to",
        inputTestId: "withdraw-receive",
        value:
          w.side === "to" && !swapped
            ? w.amount
            : quoted
            ? floorTo(quoted.receives, quoted.output.decimals, displayDecimals(quoted.output.token))
            : "",
        ...(swapped ? { approx: true } : { onChange: w.typeTo }),
        fee: selectFeeNote({
          typed: !!w.atomic,
          fee: quoted && w.fee.value,
          lastFee: w.lastFee,
          pricing: w.quote.status === "waiting",
        }),
        asset: {
          icon: <CoinIcon token={coinIcon} size={32} badge={badge} />,
          symbol: swapped ? coin : symbol,
          detail: network.name,
          onPick: onPickNetwork,
          testId: "withdraw-invest-destination",
        },
      }}
      errors={errors}
      disabledHint={w.checking ? sheetCopy.address.checking : undefined}
      notices={
        <>
          {w.screenFailed && (
            <TextLink onClick={w.screened.rescreen} testId="withdraw-invest-rescreen" inline>
              {sheetCopy.address.retry}
            </TextLink>
          )}
          <SpeedCards choice={{ ...STANDARD, eta: standardEta }} outcome={UNTIPPED} />
        </>
      }
      button={{
        title: copy.continue,
        testId: "withdraw-amount-continue",
        disabled: !quoted || w.checking,
        onClick: w.flow.review,
      }}
    />
  )
}
