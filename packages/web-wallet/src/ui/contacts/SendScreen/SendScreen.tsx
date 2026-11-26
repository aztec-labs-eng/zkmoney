import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import type { ContactRow as ContactRowData } from "@obsidion/front-core"
import { useContactDirectory } from "../../../session/contacts"
import { normalizeTag } from "@obsidion/front-core"
import {
  avatarColors,
  ContactRow,
  EmptyState,
  Icon,
  RowChevron,
  SecondaryPage,
  TextField,
  TextLink,
} from "@obsidion/web-ds"
import { filterContacts } from "@obsidion/wallet-features/contacts/contactsView"
import { PaylinkInfoModal } from "../../paylink/PaylinkInfoModal"
import { voucherAvailable } from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import { usePaylinkDeps } from "@obsidion/wallet-features/flows/paylink/usePaylinkDeps"
import { StableCopy } from "../../parts/StableCopy"
import { holdOrder, recentPeople } from "@obsidion/wallet-features/contacts/recentPeople"
import { shownContactName, shownContactTag } from "@obsidion/wallet-features/contacts/contactsView"
import { useSession } from "../../../session/session"
import { useBack } from "../../parts/hooks"
import styles from "./SendScreen.module.css"
import copy from "@obsidion/wallet-features/contacts/SendScreen/SendScreen.copy"

const RECENT_COUNT = 4
const SEND_LINE = [copy.paylinkLine.account, copy.paylinkLine.anyone]
const NO_ROWS: readonly ContactRowData[] = []

/** Send entry: paylink shortcut or pick someone recent. */
export function SendScreen() {
  const navigate = useNavigate()
  const back = useBack("/")
  const { contacts, hydrated, failed } = useContactDirectory()
  const session = useSession()
  const { contactActivity, device, identity } = session
  const sources = useStore(contactActivity)
  const ownTag = useStore(identity, (s) => s.value?.handle)
  const [query, setQuery] = useState("")
  const searching = !!query.trim()
  const found = useMemo(() => filterContacts(contacts, query), [contacts, query])
  const typed = normalizeTag(query)
  const offerTyped =
    searching &&
    !!typed &&
    typed !== ownTag &&
    !found.some((c) => c.addressKind === "aztec-l2" && normalizeTag(c.tag) === typed)
  const latest = useMemo(() => recentPeople(contacts, sources, RECENT_COUNT), [contacts, sources])
  const ready = (hydrated || failed) && !!sources.hydrated
  // The first complete order stays for this visit, though discovery finds more while it is open.
  const [held, setHeld] = useState({ session, rows: NO_ROWS })
  const shown = held.session === session ? held.rows : NO_ROWS
  const recent = ready ? holdOrder(shown, latest, contacts, RECENT_COUNT) : latest
  if (ready && (held.session !== session || recent !== held.rows))
    setHeld({ session, rows: recent })
  // Hidden until its order is known; "View all" hides too, so it never moves under a finger.
  const pending = ready ? "" : styles.sendRecentPending
  // "first-use" fronts "Send via paylink" until the user hides it; "explain" is the "Open" button.
  const [info, setInfo] = useState<"first-use" | "explain">()
  const newLink = () => navigate("/links/new")
  const deps = usePaylinkDeps(session)
  // Undefined while the allowance read is in flight.
  const [voucher, setVoucher] = useState<boolean>()
  // eslint-disable-next-line local/effect-hook -- ZKM-1943
  useEffect(() => {
    setVoucher(undefined)
    if (!deps) return
    let stale = false
    void voucherAvailable(deps).then((ok) => !stale && setVoucher(ok))
    return () => {
      stale = true
    }
  }, [deps])

  // An Ethereum contact opens its page; everyone else, a typed @tag included, opens Send to them.
  const person = (id: string, tag: string, name: string | undefined, l1 = false) => {
    const base = `/contacts/${encodeURIComponent(id)}`
    return (
      <ContactRow
        key={id}
        tag={tag}
        name={name}
        isL1={l1}
        colors={avatarColors(tag)}
        onClick={() => navigate(l1 ? base : `${base}/send`)}
      />
    )
  }

  return (
    <SecondaryPage title={copy.title} back={{ label: copy.back, onClick: back }} width="form">
      <div className={styles.sendPaylink}>
        <button
          type="button"
          className="zkm-btn-reset ww-send-option"
          onClick={() => (device.get().hidePaylinkInfo ? newLink() : setInfo("first-use"))}
        >
          <span className={styles.sendOptionBody}>
            <span className="ww-send-option__icon">
              <Icon name="link" size={24} color="#fff" />
            </span>
            <span className="ww-send-option__text">
              <span>{copy.paylink}</span>
              {/* The wording needs no read: it names the voucher until a read says there is none. */}
              <StableCopy variants={SEND_LINE} shown={voucher === false ? 0 : 1} />
            </span>
          </span>
          <RowChevron />
        </button>
        <button
          type="button"
          className={`zkm-btn-reset ${styles.sendHowto}`}
          onClick={() => setInfo("explain")}
        >
          {copy.howto}
          <span className={styles.sendHowtoCta}>{copy.open}</span>
        </button>
      </div>

      <div className={styles.sendOr}>
        <hr className="ww-divider" />
        <span>{copy.or}</span>
        <hr className="ww-divider" />
      </div>

      <div className="ww-contacts__section">
        <TextField value={query} onChange={setQuery} placeholder={copy.search} />
        {searching ? (
          (found.length > 0 || offerTyped) && (
            <div className="ww-contacts__group">
              {found.map((c) =>
                person(
                  c.id,
                  shownContactTag(c),
                  shownContactName(c),
                  c.addressKind === "ethereum-l1",
                ),
              )}
              {offerTyped && person(typed, typed, undefined)}
            </div>
          )
        ) : (
          <span className="ww-contacts__label">{copy.recent}</span>
        )}
        {searching ? null : recent.length === 0 ? (
          <div className={pending}>
            <EmptyState body={copy.empty} />
          </div>
        ) : (
          <div className={`ww-contacts__group ${pending}`}>
            {recent.map((c) =>
              person(
                c.id,
                shownContactTag(c),
                shownContactName(c),
                c.addressKind === "ethereum-l1",
              ),
            )}
          </div>
        )}
        <TextLink className={`${styles.sendAll} ${pending}`} onClick={() => navigate("/contacts")}>
          {copy.viewAll}
        </TextLink>
      </div>
      {info && (
        <PaylinkInfoModal
          offerHide={info === "first-use"}
          voucher={voucher}
          onClose={() => setInfo(undefined)}
          onGotIt={() => {
            setInfo(undefined)
            if (info === "first-use") newLink()
          }}
        />
      )}
    </SecondaryPage>
  )
}
