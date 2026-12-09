import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import type { Card, CardPage } from "@obsidion/front-core"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { fmt } from "@obsidion/wallet-features/fmt"
import { errorMessage } from "../../../errors/catalog"
import { recordAddress } from "../../../platform/auth/WebPasskeyIdentityMap"
import { useSession } from "../../../session/session"
import styles from "../card.module.css"
import copy from "./CardSandboxTools.copy"

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`

/** Whole cents of a typed dollar amount, or nothing when it is not one. */
function centsOf(typed: string): number | undefined {
  const match = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(typed.trim())
  if (!match) return undefined
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"))
  return cents > 0 ? cents : undefined
}

/**
 * Test shortcuts of a card sandbox or of a dev tier's provider simulator, under the Card screen:
 * the zkPassport step without a phone, the provider's decision, and a merchant's purchase,
 * settlement and refund. `CardScreen` shows it only where the build names such services. The
 * simulator asks for HTTP Basic: the panel asks the person for its user and password once, and
 * the page keeps them in memory (`cardControl`).
 */
export function CardSandboxTools({
  card,
  flow,
  kind,
  current,
}: {
  card: CardPage
  flow: CardFlow
  kind: string
  current: Card | undefined
}) {
  const { page } = useSession()
  const config = page.config.card
  const controls = card.control
  const control = (path: string, body: object) => {
    if (!controls) throw new WalletError("unknown", "this build names no card control routes")
    return controls.post(path, body)
  }
  const [needsLogin, setNeedsLogin] = useState(() => controls?.needsCredentials() === true)
  const [user, setUser] = useState("")
  const [password, setPassword] = useState("")
  const device = useStore(page.device)
  const step = useStore(flow.state, (s) => s.step)
  const verifying = useStore(flow.state, (s) => s.busy === "verify")
  const [busy, setBusy] = useState<string>()
  const [said, setSaid] = useState<{ text: string; failed: boolean }>()
  const [amount, setAmount] = useState("25")
  const [last, setLast] = useState<{ transactionId: string; cents: number }>()

  const run = async (name: string, work: () => Promise<string>) => {
    setBusy(name)
    setSaid(undefined)
    try {
      setSaid({ text: await work(), failed: false })
    } catch (error) {
      setSaid({ text: errorMessage(error), failed: true })
    }
    // A refusal of the credentials forgets them, so the panel asks again.
    setNeedsLogin(controls?.needsCredentials() === true)
    setBusy(undefined)
  }

  const decide = (approved: boolean) =>
    run(approved ? "approve" : "decline", async () => {
      const cardholderId =
        device.credentialId &&
        recordAddress(device.passkeyMap, page.config.rpId, device.credentialId)
      if (!cardholderId) throw new WalletError("account.locked")
      const answer = await control("/sandbox/decide", { cardholderId, approved })
      card.application.refresh()
      return fmt(config?.controlBasic ? copy.confirmed : copy.decided, {
        status: String(answer.status),
      })
    })

  // DEMO HACK, only for the December 10 2026 demo: Rain's sandbox issues no card, so the provider simulator attaches
  // an old test card of the sandbox to the approved application (zkmoney-card `e2e/sandbox/demo_attach_card.ts`).
  const attach = () =>
    run("attach", async () => {
      const cardholderId =
        device.credentialId &&
        recordAddress(device.passkeyMap, page.config.rpId, device.credentialId)
      if (!cardholderId) throw new WalletError("account.locked")
      const answer = await control("/sandbox/attach-card", { cardholderId })
      card.application.refresh()
      card.cards.refresh()
      return fmt(copy.attached, { last4: String(answer.last4) })
    })

  const simulate = (name: "authorize" | "settle" | "refund", body: object, cents: number) =>
    run(name, async () => {
      const answer = await control(`/sandbox/simulate/${name}`, body)
      if (name === "authorize" && answer.outcome === "authorized")
        setLast({ transactionId: String(answer.transactionId), cents })
      if (current) {
        card.vault(current.cardId).refresh()
        card.transactions(current.cardId).refresh()
      }
      return fmt(copy.simulated, { amount: dollars(cents), outcome: String(answer.outcome) })
    })

  const cents = centsOf(amount)
  const login = needsLogin && (
    <>
      <p className={styles.small}>{copy.loginNote}</p>
      <TextField label={copy.user} value={user} onChange={setUser} />
      <TextField label={copy.password} type="password" value={password} onChange={setPassword} />
      <PrimaryGradientButton
        title={copy.login}
        buttonStyle="secondary"
        testId="card-sandbox-login"
        isDisabled={!user || !password}
        onClick={() => {
          controls?.setCredentials(user, password)
          setPassword("")
          setNeedsLogin(false)
          setSaid(undefined)
        }}
      />
    </>
  )
  const tools = (() => {
    // DEMO HACK, only for the December 10 2026 demo: see `attach`.
    if (kind === "setup" && !current && config?.controlBasic)
      return (
        <>
          <p className={styles.small}>{copy.attachNote}</p>
          <PrimaryGradientButton
            title={copy.attach}
            buttonStyle="secondary"
            testId="card-sandbox-attach"
            isLoading={busy === "attach"}
            isDisabled={!!busy}
            onClick={() => void attach()}
          />
        </>
      )
    if (kind === "apply" && step === "steps")
      return (
        <PrimaryGradientButton
          title={copy.skipZkPassport}
          buttonStyle="secondary"
          testId="card-sandbox-verify"
          isLoading={verifying}
          onClick={() => void flow.verify(true)}
        />
      )
    if (kind === "pending")
      return (
        <>
          <PrimaryGradientButton
            title={config?.controlBasic ? copy.confirm : copy.approve}
            buttonStyle="secondary"
            testId="card-sandbox-approve"
            isLoading={busy === "approve"}
            isDisabled={!!busy}
            onClick={() => void decide(true)}
          />
          {/* Rain's sandbox decides from the last name: nothing can decline after the fact. */}
          {!config?.controlBasic && (
            <PrimaryGradientButton
              title={copy.decline}
              buttonStyle="secondary"
              testId="card-sandbox-decline"
              isLoading={busy === "decline"}
              isDisabled={!!busy}
              onClick={() => void decide(false)}
            />
          )}
        </>
      )
    if (kind === "card" && current)
      return (
        <>
          <TextField
            label={copy.purchase}
            inputMode="decimal"
            value={amount}
            onChange={setAmount}
            error={amount && cents === undefined ? copy.badAmount : undefined}
          />
          <PrimaryGradientButton
            title={copy.authorize}
            buttonStyle="secondary"
            testId="card-sandbox-authorize"
            isLoading={busy === "authorize"}
            isDisabled={!!busy || cents === undefined}
            onClick={() =>
              cents !== undefined &&
              void simulate("authorize", { cardId: current.cardId, cents }, cents)
            }
          />
          {last && (
            <>
              <PrimaryGradientButton
                title={fmt(copy.settle, { amount: dollars(last.cents) })}
                buttonStyle="secondary"
                testId="card-sandbox-settle"
                isLoading={busy === "settle"}
                isDisabled={!!busy}
                onClick={() => void simulate("settle", last, last.cents)}
              />
              <PrimaryGradientButton
                title={fmt(copy.refund, { amount: dollars(last.cents) })}
                buttonStyle="secondary"
                testId="card-sandbox-refund"
                isLoading={busy === "refund"}
                isDisabled={!!busy}
                onClick={() => void simulate("refund", last, last.cents)}
              />
            </>
          )}
        </>
      )
    return null
  })()
  if (!tools && !login) return null
  return (
    <div className={`${styles.box} ${styles.column}`} data-testid="card-sandbox-tools">
      <b>{copy.title}</b>
      <p className={styles.small}>{config?.controlBasic ? copy.simulatorNote : copy.note}</p>
      {login || tools}
      {said && (
        <p className={said.failed ? styles.error : styles.small} role="status">
          {said.text}
        </p>
      )}
    </div>
  )
}
