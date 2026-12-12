import { useMemo, useRef, useState, type ReactNode } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import {
  ChipButton,
  ClearButton,
  GradientInitialAvatar,
  GradientSpinner,
  SecondaryPage,
  IconCircle,
  PrimaryGradientButton,
  StepButton,
  avatarColors,
} from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import { normalizeTag, type SplitPayer } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { PAYMENT_REQUEST_NOTE_MAX_LEN } from "@obsidion/sdk"
import {
  filterContacts,
  shouldResolveInline,
} from "@obsidion/wallet-features/contacts/contactsView"
import { useInlineContactSearch } from "@obsidion/wallet-features/flows/contacts/useInlineContactSearch"
import {
  contactSearchFlowDeps,
  openContactSearchFlow,
} from "@obsidion/wallet-features/flows/contacts/contactSearchFlow"
import tagCopy from "@obsidion/wallet-features/contacts/TagSearchBar.copy"
import {
  resolveTagViaRegistry,
  verifyTag,
} from "@obsidion/wallet-features/flows/contacts/registryResolution"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { usdCents } from "@obsidion/wallet-features/money"
import { usePayWays } from "@obsidion/wallet-features/flows/payDetails/usePayWays"
import { openSplitFlow, tokenDecimals } from "@obsidion/wallet-features/flows/splits/splitFlow"
import {
  atLimit,
  listFull,
  shownWays,
  splitFormView,
} from "@obsidion/wallet-features/flows/splits/splitForm"
import { createSplit } from "@obsidion/wallet-features/flows/splits/splits"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { taggedPayerName } from "@obsidion/wallet-features/splits/splitPayer"
import copy from "@obsidion/wallet-features/splits/SplitFormScreen/SplitFormScreen.copy"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { useContactDirectory } from "../../../session/contacts"
import type { SplitFormLocationState, SplitLocationState } from "../../../session/routeStates"
import { useSession } from "../../../session/session"
import { useBack } from "../../parts/hooks"
import { useMenuKeys } from "../../parts/useMenuKeys"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { PayWaysEditor } from "../../payDetails/PayWaysEditor/PayWaysEditor"
import { PayeeName } from "../PayeeName/PayeeName"
import styles from "./SplitFormScreen.module.css"

/** Dev demo: the demo has no node to read the token from, so the form takes its USDC's decimals. */
const DEMO_DECIMALS = 6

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
          state: { unsent, created: true } satisfies SplitLocationState,
        }),
    },
    (latest) =>
      openSplitFlow(
        {
          create: (split) => createSplit(session, split),
          decimals: (signal) =>
            import.meta.env.DEV && session.page.demo.active()
              ? Promise.resolve(DEMO_DECIMALS)
              : tokenDecimals(session, signal),
          registered: async (tag) => (await verifyTag(session.page, tag)) !== null,
          typeAhead: async (tag) =>
            (await resolveTagViaRegistry(session.page, tag)).status === "resolved",
          from,
        },
        latest,
      ),
  )
  const s = useStore(flow.state)
  const view = splitFormView(s)
  const [typed, setTyped] = useState("")
  // A typed @tag is looked up as the side navigation's search does; a plain name never is.
  const tagQuery = typed.trim().startsWith("@") && !listFull(s) ? typed : ""
  const search = useScreenFlow({ query: tagQuery }, (latest) =>
    openContactSearchFlow(contactSearchFlowDeps(session), latest),
  )
  const lookup = useInlineContactSearch(session, search, contacts, tagQuery).panel
  const suggestionList = useRef<HTMLDivElement>(null)
  const add = async (entry: string) => {
    const was = typed
    if (await flow.add(entry)) setTyped((now) => (now === was ? "" : now))
  }
  const addKeys = useMenuKeys(suggestionList, {
    value: typed,
    onEnter: () => {
      if (!unfound) void add(typed)
    },
    onClear: () => {
      setTyped("")
      flow.typing("")
    },
  })
  const usd = (atomic: bigint) => usdCents({ atomic, decimals: s.decimals ?? 0 })
  const failure =
    s.failure &&
    ((s.failure.code &&
      errorCopy(new WalletError(s.failure.code, undefined, { data: s.failure.data }))) ||
      copy.notCreated)

  const panel = (title: string, onBack: () => void, body: ReactNode) => (
    <SecondaryPage
      title={title}
      back={{ label: copy.back, onClick: onBack }}
      width="form"
      className="ww-receive"
    >
      <div className={`ww-receive__body ${styles.body}`}>{body}</div>
    </SecondaryPage>
  )

  if (s.step === "ways")
    return (
      <PayWaysEditor
        page={panel}
        onBack={flow.back}
        title={copy.howTheyPay}
        shown={{ ids: shownWays(s, saved), set: flow.setWay }}
        footer={
          <>
            {failure && <span className="ww-receive__error">{failure}</span>}
            <PrimaryGradientButton
              title={copy.createLink}
              isLoading={s.creating}
              onClick={() => void flow.create()}
            />
          </>
        }
      />
    )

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
    <GradientInitialAvatar name={title} colors={tag ? avatarColors(tag) : undefined} size={32} />
  )

  const payeeRow = (leading: ReactNode, title: ReactNode, line: string, trailing?: ReactNode) => (
    <div className={styles.payee}>
      {leading}
      <span className={styles.who}>
        <b>{title}</b>
        <small>{line}</small>
      </span>
      {trailing && <span className={styles.trailing}>{trailing}</span>}
    </div>
  )

  const amountField = (value: string, label: string, set: (value: string) => void) => (
    <span className={`zkm-field__box ${styles.amount}`}>
      <span className={styles.currency}>$</span>
      <input
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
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
    const removable = s.custom || !("open" in payer)
    return (
      <div key={i} className={styles.person}>
        {payeeRow(
          "open" in payer ? (
            <IconCircle name="link" size={32} glyphSize={16} />
          ) : (
            avatar(title, tag)
          ),
          tag || !s.custom ? (
            title
          ) : (
            <PayeeName
              value={"name" in payer ? payer.name : ""}
              placeholder={copy.openPlace}
              label={fmt(copy.nameFor, { name: title })}
              onCommit={(name) => flow.rename(i, name)}
            />
          ),
          line,
          <>
            {s.custom &&
              amountField(amount, fmt(copy.amountFor, { name: title }), (value) =>
                flow.setAmount(i, value),
              )}
            {removable && (
              <ClearButton
                label={fmt(copy.remove, { name: title })}
                onClick={() => flow.remove(i)}
              />
            )}
          </>,
        )}
        {s.custom && view.fill === i && view.left !== undefined && (
          <span className={styles.fill}>
            <ChipButton
              label={fmt(copy.fillIn, { amount: usd(view.left) })}
              tone="accent"
              onClick={() => flow.fill(i)}
            />
          </span>
        )}
      </div>
    )
  }

  const query = typed.trim()
  const full = listFull(s)
  const addButton = (entry: string) => (
    <ChipButton
      label={copy.add}
      disabled={s.checking !== undefined || unfound}
      onClick={() => void add(entry)}
    />
  )
  const listed = (tag: string) => s.places.some((p) => "tag" in p.payer && p.payer.tag === tag)
  const suggestions =
    query && !full
      ? filterContacts(contacts, query.replace(/^@/, ""))
          .flatMap((c) =>
            c.addressKind === "aztec-l2" && !listed(c.tag.toLowerCase())
              ? [c.tag.toLowerCase()]
              : [],
          )
          .slice(0, 4)
      : []
  const typedTag = normalizeTag(tagQuery)
  const fresh = !!typedTag && typedTag !== ownTag && !listed(typedTag) && suggestions.length === 0
  const waiting = fresh && lookup.kind === "none" && shouldResolveInline(contacts, tagQuery, ownTag)
  const lookingUp = fresh && (lookup.kind === "looking-up" || waiting)
  const match =
    fresh && (lookup.kind === "add-offer" || lookup.kind === "not-upgraded")
      ? lookup.tag
      : undefined
  const reserved = fresh && lookup.kind === "reserved" ? lookup.tag : undefined
  const noOne =
    s.refusal === "unregistered" && s.refusedTag === normalizeTag(query)
      ? s.refusedTag
      : fresh && lookup.kind === "no-user-found"
      ? lookup.tag
      : undefined
  const unfound = !!tagQuery && !!(lookingUp || reserved || noOne)
  const suggestionRow = (tag: string) => {
    const title = taggedPayerName(tag, contacts)
    return (
      <button
        key={tag}
        type="button"
        className={`zkm-btn-reset ${styles.suggestion}`}
        disabled={s.checking !== undefined}
        onClick={() => void add(`@${tag}`)}
      >
        {avatar(title, tag)}
        <span className={styles.who}>
          <b>{title}</b>
          <small>{fmt(copy.tag, { tag })}</small>
        </span>
        <ChipButton label={copy.add} />
      </button>
    )
  }
  const missRow = (title: string, line: string) => (
    <div className={styles.unregistered}>
      <IconCircle name="user-unfollow" size={32} glyphSize={16} />
      <span className={styles.who}>
        <b>{title}</b>
        <small>{line}</small>
      </span>
    </div>
  )
  const addRow = (
    <>
      <div className={styles.add} data-full={full || undefined}>
        <StepButton icon="plus" size="sm" />
        <input
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          className={styles.addInput}
          aria-label={copy.addPlaceholder}
          placeholder={copy.addPlaceholder}
          disabled={full}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value)
            flow.typing(e.target.value)
          }}
          onKeyDown={addKeys}
        />
        {query && !full && addButton(typed)}
      </div>
      {(suggestions.length > 0 || lookingUp || match || reserved || noOne) && (
        <div className={styles.suggestions} ref={suggestionList}>
          {suggestions.length > 0 && (
            <span className="ww-contacts__label">{copy.yourContacts}</span>
          )}
          {suggestions.map(suggestionRow)}
          {lookingUp ? (
            <div className={styles.unregistered}>
              <GradientSpinner size={32} />
              <span className={styles.who}>
                <b>{tagCopy.lookingUp}</b>
              </span>
            </div>
          ) : match ? (
            suggestionRow(match)
          ) : reserved ? (
            missRow(fmt(tagCopy.reserved, { tag: reserved }), tagCopy.reservedHint)
          ) : (
            noOne && missRow(fmt(tagCopy.notRegistered, { tag: noOne }), tagCopy.notRegisteredHint)
          )}
        </div>
      )}
      {full ? (
        <span className={styles.note}>{fmt(copy.full, { count: s.places.length + 1 })}</span>
      ) : (
        s.refusal &&
        s.refusal !== "unregistered" && (
          <span className="ww-receive__error">{copy.refusals[s.refusal]}</span>
        )
      )}
    </>
  )

  const custom = s.custom ? (
    <>
      <div className="zkm-field">
        <div className={styles.summary}>
          <span className="zkm-field__label">{copy.whoPaysCustom}</span>
          <button
            type="button"
            className="zkm-btn-reset zkm-gradient-link ww-receive__full"
            onClick={flow.even}
          >
            {copy.splitEvenly}
          </button>
        </div>
        <div className={`ww-contacts__group ${styles.payees}`}>
          {payeeRow(
            avatar(s.myName || ownTag || copy.you, ownTag),
            <PayeeName
              value={s.myName}
              placeholder={copy.you}
              label={copy.yourName}
              own
              onCommit={flow.setMyName}
            />,
            copy.yourShare,
            <>
              {amountField(s.mine, copy.yourShare, flow.setMine)}
              <span className={styles.clearSpace} />
            </>,
          )}
          {s.places.map((_, i) => person(i))}
          {addRow}
        </div>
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
          <StepButton
            icon="minus"
            size="sm"
            label={copy.fewer}
            onClick={flow.fewer}
            disabled={s.places.length < 2}
          />
          <StepButton
            icon="plus"
            size="sm"
            label={copy.more}
            onClick={flow.more}
            disabled={atLimit(s)}
          />
        </span>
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
            className="zkm-btn-reset zkm-gradient-link ww-receive__full"
            onClick={flow.custom}
          >
            {copy.setCustom}
          </button>
        </div>
      </div>
      <div className="zkm-field">
        <span className="zkm-field__label">{copy.whoPays}</span>
        <div className={`ww-contacts__group ${styles.payees}`}>
          {s.places.flatMap((place, i) => ("open" in place.payer ? [] : [person(i)]))}
          {addRow}
        </div>
      </div>
      <span className={styles.note}>{copy.footnote}</span>
    </>
  )

  return panel(
    copy.title,
    leave,
    <>
      <section className="ww-request-form">
        <div className="zkm-field">
          <span className="zkm-field__label">{copy.total}</span>
          <label className="zkm-field__box ww-request-form__amount">
            <span className="ww-request-form__currency">$</span>
            <input
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              className="zkm-field__input"
              aria-label={copy.total}
              placeholder="0.00"
              inputMode="decimal"
              value={s.total}
              onChange={(e) => flow.setTotal(e.target.value)}
            />
            <span className="ww-request-form__unit">{copy.unit}</span>
          </label>
        </div>
        <div className="zkm-field">
          <span className="zkm-field__label">{copy.note}</span>
          <label className="zkm-field__box">
            <input
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="sentences"
              spellCheck={true}
              className="zkm-field__input"
              aria-label={copy.note}
              maxLength={PAYMENT_REQUEST_NOTE_MAX_LEN}
              placeholder={copy.notePlaceholder}
              value={s.note}
              onChange={(e) => flow.setNote(e.target.value)}
            />
          </label>
        </div>
      </section>
      {custom}
      {failure && <span className="ww-receive__error">{failure}</span>}
      <PrimaryGradientButton title={copy.continue} isDisabled={!view.ready} onClick={flow.next} />
    </>,
  )
}
