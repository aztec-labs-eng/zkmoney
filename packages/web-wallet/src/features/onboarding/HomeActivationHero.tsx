import { Fragment } from "react"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { PrimaryGradientButton, TitleGradientText } from "@obsidion/web-ds"
import bell from "../../assets/home/notification-4-line.svg"
import ethLine from "../../assets/home/eth-line.svg"
import { getConfig } from "../../config/env"
import { DepositArt } from "../../ui/DepositArt"
import { depositTokensFor, type DepositTokenOption } from "../deposit/loadDepositFacts"
import { openActivationPrompt } from "./activationPrompt"
import { registrationQuote } from "./registrationAsk"
import { formatDepositAmount, formatDepositDue } from "./steps/DepositTermsRows"
import { useRegistrationAsk } from "./useRegistrationAsk"

/** "Sep 9, 10:47": the reservation pill's date, as the campaign's CLAIM TAG BEFORE pill writes it. */
const reservedFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})

/** Whole dollars read as "$15", not "$15.00"; cents stay when there are any. */
const compact = (usd: string) => usd.replace(/\.00$/, "")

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
 * standard registration is asked to buy the tag, under a pill with the reservation's deadline; an
 * earned one only to activate. Either opens the activation sheet, which holds the address and the
 * full terms.
 */
export function HomeActivationHero({ record }: { record: PendingRegistrationRecord }) {
  const config = getConfig()
  const { terms, kind, quote, fpcCut, scheduleUnavailable } = useRegistrationAsk(config, record)
  const decimals = tokenDecimalsForNetwork(config.network)
  const free = kind === "earned_tag"
  // The ask is known before any read; the reads only move it up to a higher floor.
  const total = (quote ?? registrationQuote(undefined, kind)).total
  const due = compact(formatDepositDue(total, decimals))
  const amount = (v: bigint) => compact(formatDepositAmount(v, decimals))
  // What the tag costs all in (the fee and the portal's cut), and what is left as balance.
  const fee = quote?.fee
  const tag = fee === undefined || fpcCut === undefined ? undefined : fee + fpcCut
  const helper =
    scheduleUnavailable || tag === undefined
      ? `${due} total`
      : `${due} total · ${amount(tag)} tag + ${amount(
          total > tag ? total - tag : 0n,
        )} opening balance`
  const deadline = terms?.deadline && terms.deadline > 0 ? terms.deadline * 1000 : undefined

  return (
    <>
      <div
        className="ww-home__cta ww-home__hero"
        data-testid="home-activation-hero"
        data-kind={kind}
      >
        <DepositArt label="Network" icon={ethLine} />
        <div className="ww-home__hero-text">
          <TitleGradientText className="ww-home__hero-title" size={24} weight={700}>
            {free ? "Activate account" : "Buy your tag"}
          </TitleGradientText>
          <p className="ww-home__hero-body">
            Send {due} or more in <TokenList tokens={depositTokensFor(config.network)} />.{" "}
            {free ? "Then start using private payments." : "Anything above lands in your wallet."}
          </p>
        </div>
        <PrimaryGradientButton
          title={free ? `Deposit ${due}` : `Send ${due}`}
          testId="home-activation-cta"
          onClick={openActivationPrompt}
        />
        {!free && <p className="ww-home__hero-helper">{helper}</p>}
      </div>
      {!free && deadline !== undefined && (
        <div className="ww-home__reserved" data-testid="home-reserved-until">
          <img src={bell} alt="" width={14} height={14} />
          <span className="ww-home__reserved-dot" />
          <span className="ww-home__reserved-label">TAG RESERVED UNTIL</span>
          <span className="ww-home__reserved-value">{reservedFormat.format(deadline)}</span>
        </div>
      )}
    </>
  )
}
