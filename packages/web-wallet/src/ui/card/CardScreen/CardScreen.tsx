import { useNavigate } from "react-router-dom"
import { CardGatewayClient } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { Card, PrimaryGradientButton, ScreenNavBar } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/CardScreen/CardScreen.copy"
import { openCardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { errorMessage } from "../../../errors/catalog"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"
import styles from "./CardScreen.module.css"

const usd = (cents: bigint) => `$${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`

/**
 * `/card`. The card and its purchases come from the Card System through the User Gateway; the funds come from the
 * user's own Vault on L2 (zkmoney-card system-design §5.1). Each open resumes at the first unfinished setup step.
 */
export function CardScreen() {
  const session = useSession()
  const navigate = useNavigate()
  const url = session.page.config.cardGatewayUrl
  const oxideAccount = useStore(session.registrations.view).records[0]?.account
  if (!url) return <Notice text={copy.unavailable} onBack={() => navigate("/")} />
  if (!oxideAccount) return <Notice text={copy.noAccount} onBack={() => navigate("/")} />
  return <CardView url={url} oxideAccount={oxideAccount} onBack={() => navigate("/")} />
}

function CardView({
  url,
  oxideAccount,
  onBack,
}: {
  url: string
  oxideAccount: string
  onBack: () => void
}) {
  const session = useSession()
  const flow = useScreenFlow({ url, oxideAccount }, (latest) =>
    openCardFlow({
      client: new CardGatewayClient(latest().url),
      secretKey: () => session.page.auth.getSecretKey(),
      oxideAccount: latest().oxideAccount,
      clock: session.page,
    }),
  )
  const { phase, summary, pending, busy, failure } = useStore(flow.state)
  const card = summary?.card ?? null
  const pendingTotal = pending.reduce((sum, p) => sum + p.cents, 0n)
  return (
    <div className={styles.screen}>
      <ScreenNavBar title={copy.title} onLeading={onBack} />
      {phase && <p className={styles.phase}>{copy.phase[phase]}</p>}
      {failure !== undefined && <p className={styles.error}>{errorMessage(failure)}</p>}
      {phase === "issue" && (
        <PrimaryGradientButton
          title={copy.actions.issue}
          isLoading={busy}
          onClick={() => flow.act("issue")}
        />
      )}
      {card && (
        <Card className={styles.card}>
          <div className={styles.last4}>•••• {card.last4 ?? "····"}</div>
          {pendingTotal > 0n && (
            <div className={styles.row}>
              <span>{copy.pendingTitle}</span>
              <span>{usd(pendingTotal)}</span>
            </div>
          )}
          {summary && summary.owedCents !== "0" && (
            <p className={styles.error}>
              {copy.owed.replace("{amount}", usd(BigInt(summary.owedCents)))}
            </p>
          )}
          <div className={styles.actions}>
            {card.locked ? (
              <PrimaryGradientButton
                title={copy.actions.unlock}
                isLoading={busy}
                isDisabled={!card.liftable}
                onClick={() => flow.act("unlock")}
              />
            ) : (
              <PrimaryGradientButton
                title={copy.actions.lock}
                isLoading={busy}
                onClick={() => flow.act("lock")}
              />
            )}
            <PrimaryGradientButton
              title={copy.actions.replace}
              isLoading={busy}
              onClick={() => flow.act("replace")}
            />
          </div>
          <p className={styles.note}>{copy.lockNote}</p>
        </Card>
      )}
      {pending.length > 0 && (
        <Card className={styles.card}>
          <div className={styles.section}>{copy.pendingTitle}</div>
          {pending.map((p) => (
            <div key={p.id} className={styles.row}>
              <span>{p.merchant}</span>
              <span>{usd(p.cents)}</span>
            </div>
          ))}
        </Card>
      )}
    </div>
  )
}

function Notice({ text, onBack }: { text: string; onBack: () => void }) {
  return (
    <div className={styles.screen}>
      <ScreenNavBar title={copy.title} onLeading={onBack} />
      <p className={styles.phase}>{text}</p>
    </div>
  )
}
