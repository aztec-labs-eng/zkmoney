import { useMemo, useState } from "react"
import { useStore, type PayDetailsStore, type PayMethod } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  GlassCircleButton,
  GradientInitialAvatar,
  Icon,
  PrimaryGradientButton,
  SettingsRow,
  StatusPill,
  TextField,
  TitledGlassRowCard,
} from "@obsidion/web-ds"
import { errorCopy } from "../../../../errors/catalog"
import { fmt } from "../../../../lib/fmt"
import { useContactDirectory } from "../../../../session/contacts"
import { useSession } from "../../../../session/session"
import { usdFromCents } from "../../../../ui/format"
import { recentPeople } from "../../../contacts/recentPeople"
import { HowTheyCanPayRow } from "../../HowTheyCanPay/HowTheyCanPay"
import {
  draftSplit,
  payerOf,
  type AddRefusal,
  type DraftPerson,
  type SplitMode,
} from "../splitDraft"
import type { CreatedSplit, NewSplit } from "../splitSave"
import copy from "./SplitBill.copy"
import styles from "./SplitBill.module.css"

const RECENT_COUNT = 4
const NONE: readonly PayMethod[] = []

const nameOf = (person: DraftPerson) =>
  "tag" in person.payer ? `@${person.payer.tag}` : person.payer.name

/**
 * New request's Split bill: the bill's total split between the requester and the people added,
 * equally or by custom amounts. A tag gets the request in zk.money; a name gets a link of their own,
 * which shows the ways picked under How they can pay.
 */
export function SplitBill({
  total,
  note,
  payDetails,
  ways,
  onChooseWays,
  onNeedAmount,
  create,
  onCreated,
}: {
  total: number | null
  note: string
  payDetails: PayDetailsStore
  /** The saved ways a name's link shows; every one while unset. */
  ways: readonly number[] | undefined
  onChooseWays: () => void
  onNeedAmount: () => void
  create: (split: NewSplit) => Promise<CreatedSplit>
  onCreated: (created: CreatedSplit) => void
}) {
  const session = useSession()
  const { contacts } = useContactDirectory()
  const sources = useStore(session.contactActivity)
  const ownTag = useStore(session.identity, (s) => s.value?.handle)
  const saved = useStore(payDetails.view, (set) => set.records[0]?.methods ?? NONE)
  const [people, setPeople] = useState<DraftPerson[]>([])
  const [mode, setMode] = useState<SplitMode>("equal")
  const [typed, setTyped] = useState("")
  const [refusal, setRefusal] = useState<AddRefusal>()
  const [creating, setCreating] = useState(false)
  const [failure, setFailure] = useState<unknown>()

  const draft = draftSplit(total, people, mode)
  const names = people.some((p) => "name" in p.payer)
  const zkMoneyPeople = useMemo(
    () => contacts.filter((c) => c.addressKind !== "ethereum-l1"),
    [contacts],
  )
  const suggested = recentPeople(zkMoneyPeople, sources, RECENT_COUNT).filter(
    (c) => !people.some((p) => "tag" in p.payer && p.payer.tag === c.tag),
  )

  const add = (value: string) => {
    const payer = payerOf(value, { ownTag, people, contacts: zkMoneyPeople })
    if (typeof payer === "string") return setRefusal(payer)
    setRefusal(undefined)
    setTyped("")
    setPeople([...people, { payer, amount: "" }])
  }
  const remove = (i: number) => setPeople(people.filter((_, j) => j !== i))
  const setAmount = (i: number, amount: string) =>
    setPeople(people.map((p, j) => (j === i ? { ...p, amount } : p)))

  const submit = async () => {
    if (draft.error === "noAmount") return onNeedAmount()
    if (draft.error || creating) return
    setCreating(true)
    setFailure(undefined)
    try {
      const shown = (ways ?? saved.map((m) => m.id)).filter((id) => saved.some((m) => m.id === id))
      onCreated(
        await create({
          note: note.trim(),
          mineCents: draft.mine,
          shares: people.map((p, i) => ({ payer: p.payer, cents: draft.shares[i] ?? 0 })),
          ways: names ? shown : [],
        }),
      )
    } catch (e) {
      setFailure(e)
      setCreating(false)
    }
  }

  const amountNode = (person: DraftPerson, i: number) =>
    mode === "custom" ? (
      <label className={styles.mini}>
        $
        <input
          inputMode="decimal"
          placeholder="0.00"
          aria-label={fmt(copy.amountFor, { name: nameOf(person) })}
          value={person.amount}
          onChange={(e) => setAmount(i, e.target.value.replace(/^\$/, ""))}
        />
      </label>
    ) : (
      <span className={styles.amount}>{usdFromCents(BigInt(draft.shares[i] ?? 0))}</span>
    )

  const tabs = (value: SplitMode, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === value}
      className="zkm-btn-reset ww-request-who__tab"
      onClick={() => setMode(value)}
    >
      {label}
    </button>
  )

  return (
    <>
      <div className="ww-request-who" role="tablist" aria-label={copy.howToSplit} data-who={mode}>
        {tabs("equal", copy.equal)}
        {tabs("custom", copy.custom)}
      </div>
      <TitledGlassRowCard title={copy.whoPays}>
        <SettingsRow
          leading={<GradientInitialAvatar name={ownTag ?? copy.you} size={40} />}
          label={copy.you}
          description={copy.youNote}
          trailing={
            <span className={`${styles.amount} ${styles.mine}`}>
              {usdFromCents(BigInt(Math.max(draft.mine, 0)))}
            </span>
          }
        />
        {people.map((person, i) => (
          <SettingsRow
            key={nameOf(person)}
            leading={<GradientInitialAvatar name={nameOf(person)} size={40} />}
            label={nameOf(person)}
            description={"tag" in person.payer ? copy.inZkMoney : copy.ownLink}
            trailing={
              <span className={styles.trailing}>
                {amountNode(person, i)}
                <GlassCircleButton
                  size={28}
                  ariaLabel={fmt(copy.remove, { name: nameOf(person) })}
                  onClick={() => remove(i)}
                >
                  <Icon name="x" size={10} />
                </GlassCircleButton>
              </span>
            }
          />
        ))}
      </TitledGlassRowCard>
      <TextField
        value={typed}
        placeholder={copy.addPlaceholder}
        onChange={(value) => {
          setTyped(value)
          setRefusal(undefined)
        }}
        onSubmit={() => add(typed)}
        error={refusal && copy.refusals[refusal]}
        trailing={
          <button
            type="button"
            className={`zkm-btn-reset ${styles.addButton}`}
            onClick={() => add(typed)}
          >
            {copy.add}
          </button>
        }
      />
      {suggested.length > 0 && (
        <TitledGlassRowCard title={copy.recent}>
          {suggested.map((c) => (
            <SettingsRow
              key={c.id}
              leading={<GradientInitialAvatar name={c.name || c.tag} size={40} />}
              label={c.name || `@${c.tag}`}
              description={`@${c.tag}`}
              onClick={() => add(`@${c.tag}`)}
              trailing={<StatusPill label={copy.add} icon="plus" />}
            />
          ))}
        </TitledGlassRowCard>
      )}
      {names && <HowTheyCanPayRow store={payDetails} shown={ways} onClick={onChooseWays} />}
      <section className="ww-receive__rows">
        {draft.error && draft.error !== "noAmount" && people.length > 0 ? (
          <p className={styles.hint}>{copy.errors[draft.error]}</p>
        ) : people.length > 0 ? (
          <ConfirmationSheetDetailRow
            label={people.length === 1 ? copy.oneOwes : fmt(copy.manyOwe, { count: people.length })}
            value={
              <span className={styles.owed}>
                {usdFromCents(BigInt(draft.shares.reduce((sum, s) => sum + s, 0)))}
              </span>
            }
          />
        ) : null}
        <PrimaryGradientButton
          title={copy.create}
          isLoading={creating}
          isDisabled={!!draft.error && draft.error !== "noAmount"}
          onClick={() => void submit()}
        />
        {failure !== undefined && (
          <span className="ww-receive__error">{errorCopy(failure) ?? copy.notCreated}</span>
        )}
      </section>
    </>
  )
}
