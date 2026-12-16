import { useCallback, useState } from "react"
import { InfoBox, PageHeader, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { Network } from "@obsidion/core/constants"
import { parseDollars, type ApplicationState, type CardClient } from "@obsidion/card"
import { fmt } from "../../lib/fmt"
import { useSession } from "../../session/session"
import { useOpened } from "../parts/useScreenFlow"
import { CardHome } from "./CardHome"
import { setUpCard, type SetupStep } from "./setupFlow"
import copy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"
import { cardErrorText } from "./errorText"
import { useAction } from "./useAction"
import { useCardClient } from "./useCardClient"
import type { CardEnv } from "./cardEnv"

/** The card tab. It loads on first open, so the wallet's main bundle carries no card code. */
export default function CardScreen() {
  const connection = useCardClient()
  return (
    <div className={styles.page} data-testid="card">
      <PageHeader title={copy.title} />
      {connection.kind === "unavailable" && (
        <InfoBox title={copy.unavailable.title}>{copy.unavailable.body}</InfoBox>
      )}
      {connection.kind === "connecting" && (
        <div className={styles.hero}>
          <Spinner />
          <span className={styles.muted}>{copy.connecting}</span>
        </div>
      )}
      {connection.kind === "failed" && (
        <InfoBox title={copy.failed.title} tone="alert">
          {copy.failed.body}
        </InfoBox>
      )}
      {connection.kind === "ready" && <CardFlow client={connection.client} env={connection.env} />}
    </div>
  )
}

type Phase =
  | { kind: "loading" }
  | { kind: "intro" }
  | { kind: "apply" }
  | { kind: "status"; application: ApplicationState }
  | { kind: "setup" }
  | { kind: "home" }

/** The step the account is at: no application, an application, an approved one with no card, or a card. */
async function findPhase(client: CardClient): Promise<Phase> {
  const cards = await client.cards()
  if (cards.some((c) => c.status !== "cancelled")) return { kind: "home" }
  const application = await client
    .application()
    .catch((e: { status?: number }) => (e.status === 404 ? undefined : Promise.reject(e)))
  if (!application) return { kind: "intro" }
  if (application.status === "approved" || application.status === "finalized")
    return { kind: "setup" }
  return { kind: "status", application }
}

function CardFlow({ client, env }: { client: CardClient; env: CardEnv }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" })
  const load = useAction()
  const refresh = useCallback(async () => {
    const next = await load.run(() => findPhase(client))
    if (next) setPhase(next)
  }, [client, load])
  useOpened(() => void refresh())

  if (load.error)
    return (
      <InfoBox tone="alert" title={copy.failed.title}>
        {cardErrorText(load.error)}
      </InfoBox>
    )
  switch (phase.kind) {
    case "loading":
      return <Spinner />
    case "intro":
      return <Intro onStart={() => setPhase({ kind: "apply" })} />
    case "apply":
      return <Apply client={client} env={env} onDone={() => void refresh()} />
    case "status":
      return <ApplicationStatus application={phase.application} onRefresh={() => void refresh()} />
    case "setup":
      return <Setup client={client} env={env} onDone={() => void refresh()} />
    case "home":
      return <CardHome client={client} env={env} />
  }
}

function Intro({ onStart }: { onStart: () => void }) {
  return (
    <div className={styles.stack}>
      <h2>{copy.intro.title}</h2>
      <ul>
        {copy.intro.points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      <InfoBox>{copy.intro.kycNote}</InfoBox>
      <PrimaryGradientButton title={copy.intro.start} onClick={onStart} />
    </div>
  )
}

/** A dev target is one that also has the fake provider's sandbox: only there does the dev test proof exist. */
function useDevTarget(env: CardEnv): boolean {
  const { network } = useSession()
  return network !== Network.MAINNET && env.sandboxUrl !== undefined
}

function Apply({ client, env, onDone }: { client: CardClient; env: CardEnv; onDone: () => void }) {
  const dev = useDevTarget(env)
  const [email, setEmail] = useState("")
  const [phone, setPhone] = useState("")
  const [accepted, setAccepted] = useState(false)
  const action = useAction()
  const submit = async () => {
    const ok = await action.run(() =>
      client.apply({
        // Real KYC is a tier 2 stub. Only a dev target sends the test proof.
        kycProof: "dev-test-proof",
        phone,
        email,
        disclosuresAccepted: true,
      }),
    )
    if (ok) onDone()
  }
  return (
    <div className={styles.stack}>
      <h2>{copy.apply.title}</h2>
      {!dev && <InfoBox tone="alert">{copy.apply.kycUnavailable}</InfoBox>}
      <label className={styles.field}>
        {copy.apply.email}
        <input
          className={styles.input}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <label className={styles.field}>
        {copy.apply.phone}
        <input
          className={styles.input}
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        <span className={styles.muted}>{copy.apply.phoneHint}</span>
      </label>
      <span className={styles.muted}>{copy.apply.phoneNote}</span>
      <label>
        <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />{" "}
        {copy.apply.disclosures}
      </label>
      {action.error !== undefined && <InfoBox tone="alert">{cardErrorText(action.error)}</InfoBox>}
      <PrimaryGradientButton
        title={dev ? copy.apply.devProof : copy.apply.submit}
        isDisabled={!dev || !accepted || !email || !phone}
        isLoading={action.busy}
        onClick={() => void submit()}
      />
    </div>
  )
}

function ApplicationStatus({
  application,
  onRefresh,
}: {
  application: ApplicationState
  onRefresh: () => void
}) {
  return (
    <div className={styles.stack}>
      <InfoBox tone={application.status === "declined" ? "alert" : "note"}>
        {copy.status[application.status]}
        {application.reason ? ` ${application.reason}` : ""}
      </InfoBox>
      <PrimaryGradientButton
        title={copy.status.refresh}
        buttonStyle="secondary"
        onClick={onRefresh}
      />
    </div>
  )
}

type Step = SetupStep

function Setup({ client, env, onDone }: { client: CardClient; env: CardEnv; onDone: () => void }) {
  const [amount, setAmount] = useState("")
  const [retain, setRetain] = useState(false)
  const [step, setStep] = useState<Step | undefined>(undefined)
  const action = useAction()
  const unitsPerCent = BigInt(env.program.unitsPerCent)
  const cents = parseDollars(amount)

  const start = async () => {
    if (cents === undefined) return
    const ok = await action.run(() =>
      setUpCard(client, { units: cents * unitsPerCent, retainKeys: retain }, { onStep: setStep }),
    )
    setStep(undefined)
    if (ok) onDone()
  }

  return (
    <div className={styles.stack}>
      <h2>{copy.setup.title}</h2>
      <label className={styles.field}>
        {copy.setup.amount}
        <input
          className={styles.input}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <label>
        <input type="checkbox" checked={retain} onChange={(e) => setRetain(e.target.checked)} />{" "}
        {copy.setup.retainKeys}
      </label>
      {step && (
        <div className={styles.steps}>
          <Spinner />
          <span>{copy.setup.steps[step]}</span>
        </div>
      )}
      {action.error !== undefined && (
        <InfoBox tone="alert" title={copy.setup.failed}>
          {copy.setup.failedBody} {cardErrorText(action.error)}
        </InfoBox>
      )}
      <PrimaryGradientButton
        title={
          cents === undefined
            ? copy.setup.tryAgain
            : fmt(copy.setup.button, { amount: (Number(cents) / 100).toFixed(2) })
        }
        isDisabled={cents === undefined || cents === 0n}
        isLoading={action.busy}
        onClick={() => void start()}
      />
    </div>
  )
}
