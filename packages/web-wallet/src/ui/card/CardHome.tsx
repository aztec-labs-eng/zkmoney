import { useCallback, useState } from "react"
import {
  GradientToggle,
  InfoBox,
  PrimaryGradientButton,
  SettingsRow,
  Spinner,
} from "@obsidion/web-ds"
import {
  blockerText,
  cardStatusText,
  centsToUnits,
  declineReasonText,
  formatCents,
  LOCK_DOES_NOT_STOP,
  LOCK_STOPS,
  parseDollars,
  txnStatusText,
  userCanUnlock,
  utcClock,
  type CardClient,
  type CardRow,
  type Transaction,
  type UserVault,
  type VaultSummary,
  type VaultView,
} from "@obsidion/card"
import { WalletError } from "@obsidion/front-core"
import { fmt } from "../../lib/fmt"
import { useSession } from "../../session/session"
import { useOpened } from "../parts/useScreenFlow"
import copy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"
import { cardErrorText } from "./errorText"
import { SandboxPanel } from "./SandboxPanel"
import { useAction } from "./useAction"
import type { CardEnv } from "./cardEnv"

type Panel = "none" | "addFunds" | "withdraw" | "caps" | "more" | "txn"

type Loaded = {
  cards: CardRow[]
  card: CardRow
  vault: UserVault
  summary: VaultSummary
  view: VaultView
  txns: Transaction[]
}

async function loadHome(client: CardClient): Promise<Loaded> {
  const cards = await client.cards()
  const card = cards.find((c) => c.status !== "cancelled") ?? cards[0]
  if (!card) throw new WalletError("invariant", "The account has no card.")
  const vault = await client.openVaultAt(card.vault)
  if (!vault) throw new WalletError("invariant", "This device cannot derive the card's vault.")
  const [summary, txns, view] = await Promise.all([
    client.summary(vault),
    client.transactions(vault),
    client.vaults.view(vault),
  ])
  return { cards, card, vault, summary, view, txns }
}

const dollars = (cents: string | bigint) => `$${formatCents(cents)}`

export function CardHome({ client, env }: { client: CardClient; env: CardEnv }) {
  const [data, setData] = useState<Loaded | undefined>(undefined)
  const [panel, setPanel] = useState<Panel>("none")
  const [selected, setSelected] = useState<Transaction | undefined>(undefined)
  const load = useAction()
  const toggle = useAction()
  const reload = useCallback(async () => {
    const next = await load.run(() => loadHome(client))
    if (next) setData(next)
  }, [client, load])
  useOpened(() => void reload())

  if (load.error !== undefined && !data)
    return <InfoBox tone="alert">{cardErrorText(load.error)}</InfoBox>
  if (!data) return <Spinner />
  const { card, summary, txns } = data
  const number = card.last4
    ? fmt(copy.home.maskedNumber, { last4: card.last4 })
    : copy.home.noNumber
  const locked = card.status !== "active"
  const done = async () => {
    setPanel("none")
    await reload()
  }

  const shortfall = BigInt(summary.shortfallCents) > 0n
  return (
    <div className={styles.stack}>
      <div className={styles.hero}>
        <span className={styles.muted}>
          {copy.home.card}
          {copy.home.separator}
          {number}
          {copy.home.separator}
          {cardStatusText(card.status)}
        </span>
        <span className={styles.balance}>{dollars(summary.spendableNowCents)}</span>
        <span className={styles.muted}>
          {fmt(copy.home.held, {
            held: dollars(summary.reservedCents),
            total: dollars(summary.availableCents),
          })}
        </span>
        <div className={styles.cardArt}>
          <strong>{copy.home.cardMark}</strong>
          <div>
            <div>{number}</div>
            <div className={styles.row}>
              <span>{copy.home.virtual}</span>
              <strong>{copy.home.visa}</strong>
            </div>
          </div>
        </div>
        <div className={styles.actions}>
          <PrimaryGradientButton
            title={copy.home.addFunds}
            onClick={() => setPanel(panel === "addFunds" ? "none" : "addFunds")}
          />
          <PrimaryGradientButton
            title={copy.home.withdraw}
            buttonStyle="secondary"
            onClick={() => setPanel(panel === "withdraw" ? "none" : "withdraw")}
          />
        </div>
      </div>

      {shortfall && (
        <InfoBox
          tone="alert"
          title={fmt(copy.home.shortfall, { amount: dollars(summary.shortfallCents) })}
        >
          <RepayButton client={client} data={data} env={env} onDone={done} />
        </InfoBox>
      )}

      {summary.pendingDeposits.length > 0 && (
        <InfoBox title={copy.home.pending}>
          {summary.pendingDeposits.map((d) => (
            <div key={`${d.availableAt}-${d.amountCents}`}>
              {fmt(copy.home.pendingLine, {
                amount: dollars(d.amountCents),
                time: utcClock(d.availableAt),
              })}
            </div>
          ))}
        </InfoBox>
      )}

      {panel === "addFunds" && <AddFunds client={client} data={data} env={env} onDone={done} />}
      {panel === "withdraw" && <Withdraw client={client} data={data} env={env} onDone={done} />}
      {panel === "caps" && <Caps client={client} data={data} onDone={done} />}
      {panel === "more" && <More client={client} data={data} onDone={done} />}
      {panel === "txn" && selected && <TxnDetail txn={selected} onBack={() => setPanel("none")} />}

      <div className={styles.stack}>
        <SettingsRow
          label={copy.home.caps}
          description={fmt(copy.home.capsLine, {
            perTxn: dollars(summary.caps.perTxn),
            perDay: dollars(summary.caps.perDay),
          })}
          onClick={() => setPanel("caps")}
        />
        <SettingsRow
          label={locked ? copy.home.locked : copy.home.lock}
          description={copy.home.lockLine}
          disabled={locked && !userCanUnlock(card.status)}
          trailing={
            <GradientToggle
              isOn={locked}
              ariaLabel={copy.home.lock}
              onChange={(on) => {
                if (on !== locked && (!locked || userCanUnlock(card.status)))
                  void toggle
                    .run(() => (on ? client.api.lock(card.cardId) : client.api.unlock(card.cardId)))
                    .then(reload)
              }}
            />
          }
        />
        {toggle.error !== undefined && (
          <InfoBox tone="alert">{cardErrorText(toggle.error)}</InfoBox>
        )}
        {card.status === "locked_provider" || card.status === "blocked" ? (
          <InfoBox>{copy.home.lockedProvider}</InfoBox>
        ) : (
          <InfoBox title={LOCK_STOPS}>
            {copy.home.lockDoesNotStop}
            <ul>
              {LOCK_DOES_NOT_STOP.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </InfoBox>
        )}
        <SettingsRow
          label={copy.home.more}
          description={copy.home.moreLine}
          onClick={() => setPanel("more")}
        />
      </div>

      <div className={styles.stack}>
        <div className={styles.row}>
          <h3>{copy.home.transactions}</h3>
          <PrimaryGradientButton
            title={copy.home.refresh}
            buttonStyle="plain"
            onClick={() => void reload()}
          />
        </div>
        {txns.length === 0 && <span className={styles.muted}>{copy.home.noTransactions}</span>}
        {txns.map((t) => (
          <SettingsRow
            key={t.txnId}
            label={t.merchant.name}
            description={
              t.status === "declined"
                ? `${txnStatusText(t.status)} · ${declineReasonText(t.declineReason)}`
                : txnStatusText(t.status)
            }
            onClick={() => {
              setSelected(t)
              setPanel("txn")
            }}
            trailing={
              <span className={t.status === "declined" ? styles.declined : undefined}>
                {t.status === "refunded" ? "+" : "−"}
                {dollars(t.status === "refunded" ? t.creditedCents : t.amountCents)}
              </span>
            }
          />
        ))}
      </div>

      {BigInt(summary.withdrawableCents) < BigInt(summary.availableCents) &&
        summary.blockers.length > 0 && (
          <InfoBox title={copy.home.blockers}>
            {summary.blockers.map((b) => (
              <div key={b.kind} className={styles.row}>
                <span>{blockerText(b.kind)}</span>
                <span>{dollars(b.amountCents)}</span>
              </div>
            ))}
          </InfoBox>
        )}

      {env.sandboxUrl && (
        <SandboxPanel env={env} cardId={card.cardId} txns={txns} onDone={reload} />
      )}
    </div>
  )
}

type PanelProps = { client: CardClient; data: Loaded; onDone: () => Promise<void> }

function AmountForm({
  title,
  note,
  label,
  button,
  action,
  onSubmit,
}: {
  title: string
  note?: string
  label: string
  button: (amount: string) => string
  action: ReturnType<typeof useAction>
  onSubmit: (cents: bigint) => Promise<unknown>
}) {
  const [amount, setAmount] = useState("")
  const cents = parseDollars(amount)
  return (
    <div className={styles.stack}>
      <h3>{title}</h3>
      {note && <span className={styles.muted}>{note}</span>}
      <label className={styles.field}>
        {label}
        <input
          className={styles.input}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      {action.error !== undefined && <InfoBox tone="alert">{cardErrorText(action.error)}</InfoBox>}
      <PrimaryGradientButton
        title={button(cents === undefined ? "0.00" : formatCents(cents))}
        isDisabled={cents === undefined || cents === 0n}
        isLoading={action.busy}
        onClick={() => cents !== undefined && void action.run(() => onSubmit(cents))}
      />
    </div>
  )
}

function AddFunds({ client, data, env, onDone }: PanelProps & { env: CardEnv }) {
  const action = useAction()
  return (
    <AmountForm
      title={copy.addFunds.title}
      note={copy.addFunds.note}
      label={copy.addFunds.amount}
      button={(a) => fmt(copy.addFunds.button, { amount: `$${a}` })}
      action={action}
      onSubmit={async (cents) => {
        await client.vaults.deposit(
          data.vault.address,
          centsToUnits(cents, BigInt(env.program.unitsPerCent)),
        )
        await onDone()
      }}
    />
  )
}

function RepayButton({ client, data, env, onDone }: PanelProps & { env: CardEnv }) {
  const action = useAction()
  const cents = BigInt(data.summary.shortfallCents)
  return (
    <>
      {action.error !== undefined && <InfoBox tone="alert">{cardErrorText(action.error)}</InfoBox>}
      <PrimaryGradientButton
        title={fmt(copy.home.repay, { amount: dollars(cents) })}
        isLoading={action.busy}
        onClick={() =>
          void action
            .run(async () => {
              // The repayment is a plain deposit.
              await client.repay(data.vault, centsToUnits(cents, BigInt(env.program.unitsPerCent)))
            })
            .then(onDone)
        }
      />
    </>
  )
}

function Withdraw({ client, data, env, onDone }: PanelProps & { env: CardEnv }) {
  const fast = useAction()
  const independent = useAction()
  const { summary, vault } = data
  const rate = BigInt(env.program.unitsPerCent)
  const exit = summary.exit
  const { page } = useSession()
  const exitReady =
    exit !== undefined && BigInt(exit.payoutAt) <= BigInt(Math.floor(page.now() / 1000))
  return (
    <div className={styles.stack}>
      <AmountForm
        title={copy.withdraw.title}
        note={`${copy.withdraw.available} ${dollars(summary.withdrawableCents)} · ${
          copy.withdraw.arrives
        }`}
        label={copy.withdraw.amount}
        button={(a) => fmt(copy.withdraw.button, { amount: `$${a}` })}
        action={fast}
        onSubmit={async (cents) => {
          await client.withdraw(vault, centsToUnits(cents, rate))
          await onDone()
        }}
      />
      <h3>{copy.withdraw.independent}</h3>
      <span className={styles.muted}>{copy.withdraw.independentNote}</span>
      {independent.error !== undefined && (
        <InfoBox tone="alert">{cardErrorText(independent.error)}</InfoBox>
      )}
      {exit ? (
        <>
          <InfoBox>
            {exitReady
              ? copy.withdraw.exitReady
              : fmt(copy.withdraw.exitWaiting, { time: utcClock(exit.payoutAt) })}
          </InfoBox>
          {exitReady && (
            <PrimaryGradientButton
              title={copy.withdraw.finishExit}
              isLoading={independent.busy}
              onClick={() =>
                void independent
                  .run(() => client.finishExit(vault, BigInt(exit.amountUnits)))
                  .then(onDone)
              }
            />
          )}
        </>
      ) : (
        <PrimaryGradientButton
          title={copy.withdraw.requestExit}
          buttonStyle="secondary"
          isLoading={independent.busy}
          onClick={() =>
            void independent
              .run(() => client.requestExit(vault, BigInt(summary.availableCents) * rate))
              .then(onDone)
          }
        />
      )}
    </div>
  )
}

function Caps({ client, data, onDone }: PanelProps) {
  const { caps } = data.summary
  const [perTxn, setPerTxn] = useState(formatCents(caps.perTxn).replace(/,/g, ""))
  const [perDay, setPerDay] = useState(formatCents(caps.perDay).replace(/,/g, ""))
  const action = useAction()
  const a = parseDollars(perTxn)
  const b = parseDollars(perDay)
  return (
    <div className={styles.stack}>
      <h3>{copy.caps.title}</h3>
      <span className={styles.muted}>{copy.caps.note}</span>
      <label className={styles.field}>
        {copy.caps.perTxn}
        <input
          className={styles.input}
          value={perTxn}
          onChange={(e) => setPerTxn(e.target.value)}
        />
      </label>
      <label className={styles.field}>
        {copy.caps.perDay}
        <input
          className={styles.input}
          value={perDay}
          onChange={(e) => setPerDay(e.target.value)}
        />
      </label>
      {caps.next && (
        <InfoBox title={copy.caps.pending}>
          {fmt(copy.caps.pendingLine, {
            perTxn: dollars(caps.next.perTxn),
            perDay: dollars(caps.next.perDay),
            time: utcClock(caps.next.appliesAt),
          })}
        </InfoBox>
      )}
      {action.error !== undefined && <InfoBox tone="alert">{cardErrorText(action.error)}</InfoBox>}
      <PrimaryGradientButton
        title={copy.caps.save}
        isDisabled={a === undefined || b === undefined}
        isLoading={action.busy}
        onClick={() =>
          a !== undefined &&
          b !== undefined &&
          void action.run(() => client.setCaps(data.vault, a, b)).then(onDone)
        }
      />
    </div>
  )
}

function More({ client, data, onDone }: PanelProps) {
  const action = useAction()
  const [note, setNote] = useState<string | undefined>(undefined)
  const { card, cards } = data
  const past = cards.filter((c) => c.cardId !== card.cardId)
  return (
    <div className={styles.stack}>
      <h3>{copy.more.title}</h3>
      {action.error !== undefined && <InfoBox tone="alert">{cardErrorText(action.error)}</InfoBox>}
      {note && <InfoBox>{note}</InfoBox>}
      <SettingsRow
        label={copy.more.replace}
        description={copy.more.replaceNote}
        onClick={() =>
          void action.run(() => client.replaceCard(data.vault, card.cardId)).then(onDone)
        }
      />
      <SettingsRow
        label={copy.more.report}
        description={copy.more.reportNote}
        onClick={() =>
          void action.run(() => client.api.reportUnauthorized(card.cardId)).then(onDone)
        }
      />
      <SettingsRow
        label={copy.more.details}
        onClick={() =>
          void action
            .run(() => client.api.cardDetails(card.cardId))
            .then((r) => r !== undefined && setNote(copy.more.detailsUnavailable))
        }
      />
      <SettingsRow
        label={copy.more.recovery}
        description={copy.more.recoveryNote}
        onClick={() =>
          void action
            .run(async () => {
              const found = await client.findVaults()
              for (const f of found) {
                // A new passkey gives the account a new address: the recovery secret names it cardholder.
                if (!f.controllerIsAccount) await client.claimWithRecovery(f.vault)
                await client.register(f.vault, false)
              }
              setNote(fmt(copy.more.recovered, { count: String(found.length) }))
            })
            .then(onDone)
        }
      />
      {past.length > 0 && <h4>{copy.more.pastCards}</h4>}
      {past.map((c) => (
        <SettingsRow
          key={c.cardId}
          label={c.last4 ? fmt(copy.home.maskedNumber, { last4: c.last4 }) : c.cardId}
          description={cardStatusText(c.status)}
        />
      ))}
    </div>
  )
}

function TxnDetail({ txn, onBack }: { txn: Transaction; onBack: () => void }) {
  return (
    <div className={styles.stack}>
      <h3>{txn.merchant.name}</h3>
      <div className={styles.row}>
        <span>{txnStatusText(txn.status)}</span>
        <span>{dollars(txn.amountCents)}</span>
      </div>
      {txn.status === "declined" && (
        <InfoBox title={copy.txn.declinedBy}>{declineReasonText(txn.declineReason)}</InfoBox>
      )}
      <span className={styles.muted}>
        {txn.merchant.category}
        {txn.merchant.city ? ` · ${txn.merchant.city}` : ""}
        {txn.merchant.country ? `, ${txn.merchant.country}` : ""}
      </span>
      <PrimaryGradientButton title={copy.home.back} buttonStyle="plain" onClick={onBack} />
    </div>
  )
}
