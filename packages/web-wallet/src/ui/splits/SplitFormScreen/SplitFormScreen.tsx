import { useMemo, useState, type ReactNode } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import {
  Checkbox,
  GradientInitialAvatar,
  GradientText,
  Icon,
  IconCircle,
  PrimaryGradientButton,
  SettingsRow,
  TopNavIconButton,
  avatarColors,
} from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import type { SplitPayer } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { PAYMENT_REQUEST_NOTE_MAX_LEN } from "@obsidion/sdk"
import { filterContacts } from "@obsidion/wallet-features/contacts/contactsView"
import { verifyTag } from "@obsidion/wallet-features/flows/contacts/registryResolution"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { usdCents } from "@obsidion/wallet-features/money"
import { payWayDetail, payWayName } from "@obsidion/wallet-features/flows/payDetails/payWays"
import { usePayWays } from "@obsidion/wallet-features/flows/payDetails/usePayWays"
import { openSplitFlow, tokenDecimals } from "@obsidion/wallet-features/flows/splits/splitFlow"
import { shownWays, splitFormView } from "@obsidion/wallet-features/flows/splits/splitForm"
import { createSplit } from "@obsidion/wallet-features/flows/splits/splits"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { taggedPayerName } from "@obsidion/wallet-features/splits/splitPayer"
import editorCopy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import copy from "@obsidion/wallet-features/splits/SplitFormScreen/SplitFormScreen.copy"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { useContactDirectory } from "../../../session/contacts"
import type { SplitFormLocationState, SplitLocationState } from "../../../session/routeStates"
import { useSession } from "../../../session/session"
import { useBack } from "../../parts/hooks"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { PayWaysEditor } from "../../payDetails/PayWaysEditor/PayWaysEditor"
import { CODE_LOGO } from "../../receive/ReceiveCodeFace"
import styles from "./SplitFormScreen.module.css"

/**
 * Split a bill, routed at /splits/new: the bill and who pays what, then how they can pay. Create
 * link saves the split and opens its page.
 */
export function SplitFormScreen() {
  const navigate = useNavigate()
  const from = (useLocation().state as SplitFormLocationState | null)?.split
  const leave = useBack(REQUESTS_PATH)
  const session = useSession()
  const { contacts } = useContactDirectory()
  const ownTag = useStore(session.identity, (identity) => identity.value?.handle)
  const { details } = usePayWays(session)
  const methods = useMemo(() => details?.methods ?? [], [details])
  const saved = useMemo(() => methods.map((method) => method.id), [methods])
  const flow = useScreenFlow(
    {
      ownTag,
      saved,
      opened: ({ index, unsent }: { index: number; unsent: readonly number[] }) =>
        navigate(`/splits/${index}`, {
          replace: true,
          state: { unsent } satisfies SplitLocationState,
        }),
    },
    (latest) =>
      openSplitFlow(
        {
          create: (split) => createSplit(session, split),
          decimals: (signal) => tokenDecimals(session, signal),
          registered: async (tag) => (await verifyTag(session.page, tag)) !== null,
          from,
        },
        latest,
      ),
  )
  const s = useStore(flow.state)
  const view = splitFormView(s)
  const [typed, setTyped] = useState("")
  const usd = (atomic: bigint) => usdCents({ atomic, decimals: s.decimals ?? 0 })
  const failure =
    s.failure &&
    ((s.failure.code &&
      errorCopy(new WalletError(s.failure.code, undefined, { data: s.failure.data }))) ||
      copy.notCreated)

  const head = (title: string, onBack: () => void) => (
    <div className="ww-panel__head ww-modal__head">
      <span className="ww-modal__head-slot">
        <TopNavIconButton icon="arrow-left" ariaLabel={copy.back} onClick={onBack} />
      </span>
      <span className="ww-modal__head-title">
        <GradientText size={24} weight={700}>
          {title}
        </GradientText>
      </span>
      <span className="ww-modal__head-slot" />
    </div>
  )
  const panel = (title: string, onBack: () => void, body: ReactNode) => (
    <div className="ww-panel ww-receive">
      {head(title, onBack)}
      <div className={`ww-panel__scroll ww-receive__body ${styles.body}`}>{body}</div>
    </div>
  )

  if (s.step === "payWays") return panel(editorCopy.title, flow.back, <PayWaysEditor />)

  if (s.step === "ways") {
    const shown = shownWays(s, saved)
    return panel(
      copy.howTheyPay,
      flow.back,
      <>
        <section className={styles.section}>
          <span className="ww-contacts__label">{copy.alwaysOn}</span>
          <div className="ww-contacts__group">
            <SettingsRow
              leading={<img className={styles.logo} src={CODE_LOGO} alt="" />}
              label={copy.zkMoney}
              labelSize={15}
              description={copy.private}
            />
            <SettingsRow
              icon="wallet"
              label={copy.anyWallet}
              labelSize={15}
              description={copy.anyWalletNote}
            />
          </div>
        </section>
        <section className={styles.section}>
          <span className="ww-contacts__label">{copy.otherWays}</span>
          <div className="ww-contacts__group">
            {methods.map((method) => (
              <SettingsRow
                key={method.id}
                icon={method.kind === "bank" ? "bank" : undefined}
                leading={
                  method.kind === "bank" ? undefined : (
                    <GradientInitialAvatar name={payWayName(method)} size={40} />
                  )
                }
                label={payWayName(method)}
                labelSize={15}
                description={payWayDetail(method)}
                trailing={
                  <Checkbox
                    label={payWayName(method)}
                    checked={shown.includes(method.id)}
                    onChange={(on) => flow.setWay(method.id, on)}
                  />
                }
              />
            ))}
            <SettingsRow icon="plus" label={copy.addWays} labelSize={15} onClick={flow.editWays} />
          </div>
          <span className="ww-receive__hint">{copy.waysNote}</span>
        </section>
        {failure && <span className="ww-receive__error">{failure}</span>}
        <PrimaryGradientButton
          title={copy.createLink}
          isLoading={s.creating}
          onClick={() => void flow.create()}
        />
      </>,
    )
  }

  const who = (payer: SplitPayer) =>
    "tag" in payer
      ? {
          title: taggedPayerName(payer.tag, contacts),
          line: fmt(copy.tag, { tag: payer.tag }),
          tag: payer.tag,
        }
      : "name" in payer
      ? { title: payer.name, line: copy.nameOnly }
      : { title: copy.openPlace, line: copy.openPlaceNote }

  const avatar = (title: string, tag?: string) => (
    <GradientInitialAvatar name={title} colors={tag ? avatarColors(tag) : undefined} size={40} />
  )

  const amountField = (value: string, label: string, set: (value: string) => void) => (
    <span className={`zkm-field__box ${styles.amount}`}>
      <span className={styles.currency}>$</span>
      <input
        className="zkm-field__input"
        aria-label={label}
        inputMode="decimal"
        placeholder="0.00"
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </span>
  )

  const person = (i: number) => {
    const { payer, amount } = s.places[i]!
    const { title, line, tag } = who(payer)
    const removable = s.custom ? s.places.length > 1 : !("open" in payer)
    return (
      <div key={i} className={styles.person}>
        <SettingsRow
          leading={"open" in payer ? <IconCircle name="link" /> : avatar(title, tag)}
          label={title}
          labelSize={15}
          description={line}
          trailing={
            <span className={styles.trailing}>
              {s.custom &&
                amountField(amount, fmt(copy.amountFor, { name: title }), (value) =>
                  flow.setAmount(i, value),
                )}
              {removable && (
                <button
                  type="button"
                  className="zkm-btn-reset"
                  aria-label={fmt(copy.remove, { name: title })}
                  onClick={() => flow.remove(i)}
                >
                  <Icon name="x" size={16} />
                </button>
              )}
            </span>
          }
        />
        {s.custom && view.fill === i && view.left !== undefined && (
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-activity__chip"
            data-active
            onClick={() => flow.fill(i)}
          >
            {fmt(copy.fillIn, { amount: usd(view.left) })}
          </button>
        )}
      </div>
    )
  }

  const add = async (entry: string) => {
    const was = typed
    if (await flow.add(entry)) setTyped((now) => (now === was ? "" : now))
  }
  const query = typed.trim()
  const listed = (tag: string) => s.places.some((p) => "tag" in p.payer && p.payer.tag === tag)
  const suggestions = query
    ? filterContacts(contacts, query.replace(/^@/, ""))
        .flatMap((c) =>
          c.addressKind === "aztec-l2" && !listed(c.tag.toLowerCase()) ? [c.tag.toLowerCase()] : [],
        )
        .slice(0, 4)
    : []
  const addRow = (
    <>
      <div className={styles.add}>
        <IconCircle name="plus" />
        <input
          className={styles.addInput}
          aria-label={copy.addPlaceholder}
          placeholder={copy.addPlaceholder}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void add(typed)}
        />
      </div>
      {query && (
        <div className={styles.suggestions}>
          {suggestions.length > 0 && (
            <span className="ww-contacts__label">{copy.yourContacts}</span>
          )}
          {[
            ...suggestions.map((tag): { tag?: string; entry: string } => ({
              tag,
              entry: `@${tag}`,
            })),
            ...(suggestions.includes(query.replace(/^@/, "").toLowerCase())
              ? []
              : [{ entry: query }]),
          ].map(({ tag, entry }) => {
            const title = tag ? taggedPayerName(tag, contacts) : entry
            return (
              <SettingsRow
                key={entry}
                leading={avatar(title, tag)}
                label={title}
                labelSize={15}
                description={
                  tag
                    ? fmt(copy.tag, { tag })
                    : entry.startsWith("@")
                    ? fmt(copy.tag, { tag: entry.slice(1) })
                    : copy.nameOnly
                }
                trailing={
                  <button
                    type="button"
                    className="zkm-btn-reset zkm-pressable ww-activity__chip"
                    disabled={s.checking !== undefined}
                    onClick={() => void add(entry)}
                  >
                    {copy.add}
                  </button>
                }
              />
            )
          })}
        </div>
      )}
      {s.refusal && <span className="ww-receive__error">{copy.refusals[s.refusal]}</span>}
    </>
  )

  const custom = s.custom ? (
    <>
      <div className={styles.summary}>
        <span className="zkm-field__label">{copy.whoPaysCustom}</span>
        <button type="button" className="zkm-btn-reset ww-receive__full" onClick={flow.even}>
          {copy.splitEvenly}
        </button>
      </div>
      <div className="ww-contacts__group">
        <SettingsRow
          leading={avatar(ownTag ?? copy.you, ownTag)}
          label={copy.you}
          labelSize={15}
          description={copy.yourShare}
          trailing={amountField(s.mine, copy.yourShare, flow.setMine)}
        />
        {s.places.map((_, i) => person(i))}
        {addRow}
      </div>
      {view.total !== undefined && view.left !== undefined && (
        <span className={styles.note}>
          {view.left > 0n
            ? fmtNodes(copy.leftToAssign, { left: <b>{usd(view.left)}</b>, total: usd(view.total) })
            : view.left < 0n
            ? fmt(copy.overAssigned, { over: usd(-view.left) })
            : fmtNodes(copy.addsUp, {
                total: <b>{usd(view.total)}</b>,
                back: <b className={styles.back}>{usd(view.back ?? 0n)}</b>,
              })}
        </span>
      )}
    </>
  ) : (
    <>
      <div className="zkm-field">
        <span className="zkm-field__label">{copy.people}</span>
        <span className={`zkm-field__box ${styles.stepper}`}>
          <span className={styles.count}>
            {fmt(copy.peopleCount, { count: s.places.length + 1 })}
          </span>
          <TopNavIconButton icon="minus" ariaLabel={copy.fewer} onClick={flow.fewer} />
          <TopNavIconButton icon="plus" ariaLabel={copy.more} onClick={flow.more} />
        </span>
      </div>
      <div className={styles.summary}>
        <span className={styles.note}>
          {view.each !== undefined &&
            view.back !== undefined &&
            fmtNodes(copy.eachPays, {
              each: <b>{usd(view.each)}</b>,
              back: <b className={styles.back}>{usd(view.back)}</b>,
            })}
        </span>
        <button
          type="button"
          className="zkm-btn-reset ww-receive__full"
          disabled={!view.ready}
          onClick={flow.custom}
        >
          {copy.setCustom}
        </button>
      </div>
      <span className="zkm-field__label">{copy.whoPays}</span>
      <div className="ww-contacts__group">
        {s.places.flatMap((place, i) => ("open" in place.payer ? [] : [person(i)]))}
        {addRow}
      </div>
      <span className={styles.note}>{copy.footnote}</span>
    </>
  )

  return panel(
    copy.title,
    leave,
    <>
      <section className="ww-request-form">
        <label className="zkm-field">
          <span className="zkm-field__label">{copy.total}</span>
          <span className="zkm-field__box ww-request-form__amount">
            <span className="ww-request-form__currency">$</span>
            <input
              className="zkm-field__input"
              aria-label={copy.total}
              placeholder="0.00"
              inputMode="decimal"
              value={s.total}
              onChange={(e) => flow.setTotal(e.target.value)}
            />
            <span className="ww-request-form__unit">{copy.unit}</span>
          </span>
        </label>
        <label className="zkm-field">
          <span className="zkm-field__label">{copy.note}</span>
          <span className="zkm-field__box">
            <input
              className="zkm-field__input"
              aria-label={copy.note}
              maxLength={PAYMENT_REQUEST_NOTE_MAX_LEN}
              placeholder={copy.notePlaceholder}
              value={s.note}
              onChange={(e) => flow.setNote(e.target.value)}
            />
          </span>
        </label>
      </section>
      {custom}
      {failure && <span className="ww-receive__error">{failure}</span>}
      <PrimaryGradientButton title={copy.continue} isDisabled={!view.ready} onClick={flow.next} />
    </>,
  )
}
