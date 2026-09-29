import { Fragment } from "react"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { PrimaryGradientButton, TitleGradientText } from "@obsidion/web-ds"
import ethLine from "../../assets/home/eth-line.svg"
import { getConfig } from "../../config/env"
import { DepositArt } from "../../ui/DepositArt"
import { depositTokensFor, type DepositTokenOption } from "../deposit/loadDepositFacts"
import { openActivationPrompt } from "./activationPrompt"
import { registrationQuote } from "./registrationAsk"
import { formatDepositAmount, formatDepositDue } from "./steps/DepositTermsRows"
import { useRegistrationAsk } from "./useRegistrationAsk"

/** "DAI, USDC, or USDT", each with its icon, as the deposit picker orders them. */
function TokenList({ tokens }: { tokens: DepositTokenOption[] }) {
  const last = tokens.length - 1
  return tokens.map((token, i) => (
    <Fragment key={token.symbol}>
      {i > 0 && (i < last ? ", " : last > 1 ? ", or " : " or ")}
      <span className="ww-home__hero-token">
        <img src={token.icon} alt="" width={14} height={14} />
        {token.symbol}
      </span>
    </Fragment>
  ))
}

/**
 * Home's wallet-card hero while the name waits for its deposit (Figma "Home variations"). A
 * standard registration is asked to buy the tag; an earned one only to activate. Either opens the
 * activation sheet, which holds the address and the full terms.
 */
export function HomeActivationHero({ record }: { record: PendingRegistrationRecord }) {
  const config = getConfig()
  const { kind, quote, sweepFee, fpcCut, scheduleUnavailable } = useRegistrationAsk(config, record)
  const decimals = tokenDecimalsForNetwork(config.network)
  const free = kind === "earned_tag"
  // The ask is known before any read; the reads only move it up to a higher floor.
  const total = (quote ?? registrationQuote(undefined, kind)).total
  const due = formatDepositDue(total, decimals)
  const amount = (v: bigint) => formatDepositAmount(v, decimals)
  // The split the sheet's rows show, once every figure behind it has landed.
  const fee = quote?.fee
  const priced =
    !scheduleUnavailable && fee !== undefined && sweepFee !== undefined && fpcCut !== undefined
  const helper = !priced
    ? `${due} total`
    : `${due} total · ${amount(fee > sweepFee ? fee - sweepFee : 0n)} tag + ${amount(
        sweepFee + fpcCut,
      )} network funding + ${amount(
        total > fee + fpcCut ? total - fee - fpcCut : 0n,
      )} opening balance`

  return (
    <div className="ww-home__cta ww-home__hero" data-testid="home-activation-hero" data-kind={kind}>
      <DepositArt label="Network" icon={ethLine} />
      <div className="ww-home__hero-text">
        <TitleGradientText className="ww-home__hero-title" size={24} weight={700}>
          {free ? "Activate account" : "Buy your tag"}
        </TitleGradientText>
        <p className="ww-home__hero-body">
          Send {due} or more in <TokenList tokens={depositTokensFor(config.network)} />. Anything
          above lands in your wallet.
        </p>
      </div>
      <PrimaryGradientButton
        title={free ? `Deposit ${due}` : "Buy tag & deposit"}
        testId="home-activation-cta"
        onClick={openActivationPrompt}
      />
      {!free && <p className="ww-home__hero-helper">{helper}</p>}
    </div>
  )
}
