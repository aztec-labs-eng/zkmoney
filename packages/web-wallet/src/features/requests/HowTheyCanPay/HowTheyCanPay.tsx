import { useState } from "react"
import {
  MAX_PAY_METHODS,
  nextPayMethodId,
  useStore,
  type PayDetails,
  type PayDetailsStore,
  type PayMethod,
} from "@obsidion/front-core"
import {
  GlassRowCard,
  GradientText,
  Icon,
  InfoBox,
  PrimaryGradientButton,
  RowChevron,
  SettingsRow,
  StatusPill,
  TitledGlassRowCard,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { errorCopy } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { PAY_KIND_ICON, payKindBrand, payMethodRow } from "../payMethodRow"
import { PayMethodForm } from "../PayMethodForm/PayMethodForm"
import { PayMethodMark } from "../PayMethodMark/PayMethodMark"
import copy from "./HowTheyCanPay.copy"
import styles from "./HowTheyCanPay.module.css"

type PayKind = PayMethod["kind"]
type BankKind = "iban" | "bank" | "usBank"
/** A way to add as the list and the picker offer it: every bank format is one Bank account. */
type Pick = Exclude<PayKind, BankKind> | "bankAccount"

const BANK_KINDS: readonly BankKind[] = ["iban", "usBank", "bank"]
const pickOf = (kind: PayKind): Pick =>
  (BANK_KINDS as readonly PayKind[]).includes(kind) ? "bankAccount" : (kind as Pick)

/** The ways most people add, offered on the list until one of each is saved. */
const POPULAR: readonly Pick[] = ["bankAccount", "revolut", "venmo", "paypal"]
const PICKS: readonly Pick[] = ["bankAccount", "revolut", "venmo", "paypal", "crypto", "other"]
const NOTES: Partial<Record<Pick, string>> = copy.kindNotes
const NONE: readonly PayMethod[] = []

type Step =
  | { name: "list" }
  | { name: "kinds" }
  | { name: "bankFormats"; back: Step }
  | { name: "form"; kind: PayKind; method?: PayMethod; back: Step }

function PickMark({ pick }: { pick: Pick }) {
  const kind = pick === "bankAccount" ? "iban" : pick
  return <PayMethodMark brand={payKindBrand(kind)} icon={PAY_KIND_ICON[kind]} />
}

/** The ids of the saved ways a request shows: every one while `shown` is unset. */
const pickedOf = (methods: readonly PayMethod[], shown: readonly number[] | undefined) =>
  methods.map((m) => m.id).filter((id) => !shown || shown.includes(id))

/** What a saved way's row says under its name: the account, then whose it is. */
function summary(method: PayMethod) {
  const row = payMethodRow(method)
  return [row.account, ...row.lines].filter(Boolean).join(" · ")
}

/**
 * The New request row naming every way the request can be paid; it opens {@link HowTheyCanPay}.
 */
export function HowTheyCanPayRow({
  store,
  shown,
  onClick,
}: {
  store: PayDetailsStore
  shown: readonly number[] | undefined
  onClick: () => void
}) {
  const methods = useStore(store.view, (set) => set.records[0]?.methods ?? NONE)
  const picked = pickedOf(methods, shown)
  const names = methods.filter((m) => picked.includes(m.id)).map((m) => payMethodRow(m).label)
  return (
    <GlassRowCard>
      <SettingsRow
        icon="wallet"
        label={copy.title}
        description={[copy.zkMoney, ...names].join(", ")}
        onClick={onClick}
        trailing={<RowChevron />}
      />
    </GlassRowCard>
  )
}

/**
 * The ways a request can be paid, and the account's saved ways outside zk.money to pick from, add
 * to and edit. `save` publishes the account's whole record; `onShow` gets the ways the request shows.
 */
export function HowTheyCanPay({
  store,
  shown,
  ethereum = true,
  save,
  onShow,
  onBack,
}: {
  store: PayDetailsStore
  shown: readonly number[] | undefined
  /** The request takes payments from any Ethereum wallet: it holds a deposit address. */
  ethereum?: boolean
  save: (details: PayDetails) => Promise<void>
  onShow: (ways: readonly number[]) => void
  onBack: () => void
}) {
  const record = useStore(store.view, (set) => set.records[0])
  const methods = record?.methods ?? NONE
  const picked = pickedOf(methods, shown)
  const [step, setStep] = useState<Step>({ name: "list" })
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<unknown>()
  const nextId = nextPayMethodId(record)
  const canAdd = nextId !== undefined && methods.length < MAX_PAY_METHODS

  const open = (next: Step) => {
    setFailure(undefined)
    setStep(next)
  }

  const choose = (pick: Pick, back: Step) =>
    open(
      pick === "bankAccount" ? { name: "bankFormats", back } : { name: "form", kind: pick, back },
    )

  const publish = async (next: readonly PayMethod[], lastId: number) => {
    setSaving(true)
    setFailure(undefined)
    try {
      await save({ lastId, methods: next })
      return true
    } catch (e) {
      setFailure(e)
      return false
    } finally {
      setSaving(false)
    }
  }

  const keep = async (method: PayMethod) => {
    const known = methods.some((m) => m.id === method.id)
    const next = known
      ? methods.map((m) => (m.id === method.id ? method : m))
      : [...methods, method]
    if (!(await publish(next, Math.max(record?.lastId ?? 0, method.id)))) return
    if (!known) onShow([...picked, method.id])
    setStep({ name: "list" })
  }

  const remove = async (id: number) => {
    if (
      !(await publish(
        methods.filter((m) => m.id !== id),
        record?.lastId ?? id,
      ))
    )
      return
    onShow(picked.filter((p) => p !== id))
    setStep({ name: "list" })
  }

  const toggle = (id: number) =>
    onShow(
      picked.includes(id)
        ? picked.filter((p) => p !== id)
        : methods.map((m) => m.id).filter((m) => m === id || picked.includes(m)),
    )

  const title =
    step.name === "list"
      ? copy.title
      : step.name === "kinds"
      ? copy.pickKind
      : step.name === "bankFormats"
      ? copy.kinds.bankAccount
      : copy.kinds[pickOf(step.kind)]

  const back = () => {
    if (step.name === "list") onBack()
    else open(step.name === "kinds" ? { name: "list" } : step.back)
  }

  const list = (
    <>
      <p className={styles.lead}>{copy.lead}</p>
      <GlassRowCard>
        <SettingsRow
          icon="shield-check"
          label={copy.zkMoney}
          description={copy.zkMoneyNote}
          trailing={<StatusPill label={copy.alwaysOn} />}
        />
        {ethereum && (
          <SettingsRow
            icon="link"
            label={copy.ethereumLabel}
            description={copy.ethereumNote}
            trailing={<StatusPill label={copy.alwaysOn} />}
          />
        )}
      </GlassRowCard>
      <TitledGlassRowCard title={copy.otherWays}>
        {methods.map((method) => {
          const row = payMethodRow(method)
          const on = picked.includes(method.id)
          return (
            <div key={method.id} className={styles.saved}>
              <SettingsRow
                leading={<PayMethodMark brand={row.brand} icon={row.icon} />}
                label={row.label}
                description={<span className={styles.summary}>{summary(method)}</span>}
                onClick={() =>
                  open({ name: "form", kind: method.kind, method, back: { name: "list" } })
                }
              />
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                aria-label={fmt(copy.show, { label: row.label })}
                className={`zkm-btn-reset ${styles.check}`}
                onClick={() => toggle(method.id)}
              >
                {on && <Icon name="check" size={14} />}
              </button>
            </div>
          )
        })}
        {canAdd &&
          POPULAR.filter((pick) => !methods.some((m) => pickOf(m.kind) === pick)).map((pick) => (
            <SettingsRow
              key={pick}
              leading={<PickMark pick={pick} />}
              label={copy.kinds[pick]}
              description={NOTES[pick]}
              onClick={() => choose(pick, { name: "list" })}
              trailing={<StatusPill label={copy.add} icon="plus" />}
            />
          ))}
        {canAdd && (
          <SettingsRow
            icon="plus"
            label={copy.addAnother}
            description={copy.addAnotherNote}
            onClick={() => open({ name: "kinds" })}
            trailing={<RowChevron />}
          />
        )}
      </TitledGlassRowCard>
      <InfoBox title={copy.noticeTitle}>{copy.notice}</InfoBox>
      <PrimaryGradientButton title={copy.done} onClick={onBack} />
    </>
  )

  const kinds = (
    <GlassRowCard>
      {PICKS.map((pick) => (
        <SettingsRow
          key={pick}
          leading={<PickMark pick={pick} />}
          label={copy.kinds[pick]}
          description={NOTES[pick]}
          onClick={() => choose(pick, step)}
          trailing={<RowChevron />}
        />
      ))}
    </GlassRowCard>
  )

  const bankFormats = (
    <GlassRowCard>
      {BANK_KINDS.map((kind) => (
        <SettingsRow
          key={kind}
          label={copy.bankFormats[kind]}
          description={copy.bankFormatNotes[kind]}
          onClick={() => open({ name: "form", kind, back: step })}
          trailing={<RowChevron />}
        />
      ))}
    </GlassRowCard>
  )

  return (
    <div className="ww-panel ww-receive" data-testid="how-they-can-pay">
      <div className="ww-panel__head ww-modal__head">
        <span className="ww-modal__head-slot">
          <TopNavIconButton icon="arrow-left" ariaLabel={copy.back} onClick={back} />
        </span>
        <span className="ww-modal__head-title">
          <GradientText size={24} weight={700}>
            {title}
          </GradientText>
        </span>
        <span className="ww-modal__head-slot" />
      </div>
      <div className="ww-panel__scroll ww-receive__body">
        <div className={styles.body}>
          {step.name === "list" ? (
            list
          ) : step.name === "kinds" ? (
            kinds
          ) : step.name === "bankFormats" ? (
            bankFormats
          ) : (
            <PayMethodForm
              key={step.method?.id ?? step.kind}
              kind={step.kind}
              method={step.method}
              id={step.method?.id ?? nextId ?? 0}
              saving={saving}
              error={failure === undefined ? undefined : errorCopy(failure) ?? copy.notSaved}
              onSave={(method) => void keep(method)}
              onRemove={step.method && ((id) => void remove(id))}
            />
          )}
        </div>
      </div>
    </div>
  )
}
