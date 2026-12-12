import { PrimaryGradientButton, SettingsRow } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { cardStatusView, usd } from "@obsidion/wallet-features/card/cardView"
import { useNavigate } from "react-router-dom"
import { useCard } from "./CardProvider"
import { CARD_PATH, CardScreen, ErrorNote, Note, Row, useAction } from "./cardParts"
import styles from "./card.module.css"

/** The card tab's home: what the Vault holds, the card, and the way to each card screen. */
export function CardHome() {
  const { overview, reload } = useCard()
  const navigate = useNavigate()
  if (overview.status === "loading") {
    return (
      <CardScreen title={copy.title} backTo={null}>
        <p data-testid="card-loading">{copy.loading}</p>
      </CardScreen>
    )
  }
  if (overview.status === "failed") {
    return (
      <CardScreen title={copy.title} backTo={null}>
        <ErrorNote message={overview.words} />
        <PrimaryGradientButton title={copy.retry} onClick={reload} testId="card-retry" />
      </CardScreen>
    )
  }
  const { vault, application, cards, balances, errors } = overview.value
  if (!vault || application === undefined || application.status !== "approved") {
    // No Vault, or no approved application: the way on is the apply flow, which shows the application's status.
    return (
      <CardScreen title={copy.title} backTo={null}>
        <ErrorNote message={errors.application} />
        {application && (
          <Note testId="card-application-status">
            {application.status === "declined"
              ? `${copy.apply.declined} ${application.reason ?? ""}`
              : application.status === "needs_info"
              ? `${copy.apply.needsInfo} ${application.reason ?? ""}`
              : copy.apply.pending}
          </Note>
        )}
        <PrimaryGradientButton
          title={copy.apply.title}
          onClick={() => navigate(`${CARD_PATH}/apply`)}
          testId="card-go-apply"
        />
      </CardScreen>
    )
  }
  const card = cards.find((c) => c.status !== "cancelled")
  const shortfall = balances ? BigInt(balances.shortfall) : 0n
  return (
    <CardScreen title={copy.title} backTo={null}>
      <ErrorNote message={errors.cards ?? errors.balances ?? errors.vaultState} />
      {balances && (
        <>
          <div className={styles.big} data-testid="card-balance">
            {usd(BigInt(balances.tokens))}
          </div>
          <Row label={copy.home.balance} value="" />
          {BigInt(balances.credit) > 0n && (
            <Row
              label={copy.home.credit}
              value={usd(BigInt(balances.credit))}
              testId="card-credit"
            />
          )}
        </>
      )}
      {shortfall > 0n && (
        <Note testId="card-shortfall">
          {copy.home.shortfall} {usd(shortfall)}. {copy.home.shortfallNote}
        </Note>
      )}
      {card ? (
        <Row
          label={`${copy.details.last4} ${card.last4}`}
          value={cardStatusView(card).status}
          testId="card-status"
        />
      ) : (
        <ReissueCard />
      )}
      <SettingsRow label={copy.home.fund} onClick={() => navigate(`${CARD_PATH}/fund`)} />
      <SettingsRow label={copy.home.details} onClick={() => navigate(`${CARD_PATH}/details`)} />
      <SettingsRow label={copy.home.caps} onClick={() => navigate(`${CARD_PATH}/caps`)} />
      <SettingsRow label={copy.home.withdraw} onClick={() => navigate(`${CARD_PATH}/withdraw`)} />
      <SettingsRow label={copy.home.history} onClick={() => navigate(`${CARD_PATH}/history`)} />
      <SettingsRow label={copy.home.recovery} onClick={() => navigate(`${CARD_PATH}/recovery`)} />
    </CardScreen>
  )
}

/** An approved application with no card yet: issue it, and put it on the Vault. */
function ReissueCard() {
  const { port, overview, reload } = useCard()
  const vault = overview.status === "ready" ? overview.value.vault : undefined
  const issue = useAction(async () => {
    if (vault) await port.issueAndAddCard(vault)
  }, reload)
  return (
    <>
      <Note testId="card-none">{copy.home.noCard}</Note>
      <ErrorNote message={issue.error} />
      <PrimaryGradientButton
        title={copy.home.issue}
        isLoading={issue.busy}
        onClick={() => void issue.run()}
        testId="card-issue"
      />
    </>
  )
}
