import { useEffect, useMemo, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { getAddress, isAddress, type Address } from "viem"
import {
  shortenAddressSm,
  useEnsAddress,
  useStore,
  type Contact,
  type ContactRow as ContactRowData,
} from "@obsidion/front-core"
import {
  AvatarStrip,
  ContactAvatar,
  MenuList,
  MenuListRow,
  PageHeader,
  PillButton,
  PrivacyRating,
  SearchField,
  SearchResultRow,
  SectionHeader,
  StatusBadge,
} from "@obsidion/web-ds"
import { useActionGuard } from "../../actionGate"
import { contactBook, useContactDirectory } from "../../../session/contacts"
import { useSession } from "../../../session/session"
import { useL1Wallet } from "../../../session/useL1Wallet"
import { useWalletPrivacy } from "../../../session/useWalletPrivacy"
import {
  ETHERFI_PROVIDER,
  isEtherfiContact,
  useSavedL1Wallets,
} from "../../../session/savedL1Wallets"
import { localVerdict, useDepositFunders } from "../../../session/addressFacts"
import type { WithdrawFlowEntry, WithdrawLocationState } from "../../../session/routeStates"
import type { ContactLocationState } from "../../../session/routeStates"
import { useBack } from "../../../ui/hooks"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
import { StableCopy } from "../../../ui/StableCopy"
import badgeCopy from "../../../ui/PrivacyBadge/PrivacyBadge.copy"
import { fmt } from "../../../lib/fmt"
import { PaylinkInfoModal, shownVariant } from "../../paylink/PaylinkInfoModal"
import { voucherAvailable } from "../../paylink/sponsoredPaylink"
import { usePaylinkDeps } from "../../paylink/usePaylinkDeps"
import { ETHERFI_CONTACT_NAME, useEtherfiAvailable } from "../../withdraw/etherfi"
import { isEtherfiCash, useEtherfiAddressVerdict } from "../../withdraw/etherfiCheck"
import { useWithdrawals } from "../../withdraw/useWithdrawals"
import ensCopy from "../../withdraw/WithdrawFlow/WithdrawFlow.copy"
import { recipientNotUpgradedCopy } from "../../migration/upgradeCopy"
import { ContactKindAvatar } from "../ContactsScreen/ContactsScreen"
import { contactKindOf, contactRating } from "../contactKinds"
import { contactDisplayName, filterContacts } from "../contactsView"
import { holdOrder, recentPeople } from "../recentPeople"
import { useInlineContactSearch } from "../useInlineContactSearch"
import { useNotUpgradedTags } from "../useNotUpgradedTags"
import styles from "./SendScreen.module.css"
import copy from "./SendScreen.copy"

const RECENT_COUNT = 4
/** Most a typed name or @tag lists among the contacts it matches. */
const MATCH_COUNT = 5
const ADDRESS_LENGTH = 42
const PAYLINK_LINE = [copy.paylinkLine.account, copy.paylinkLine.anyone]
const NO_ROWS: readonly ContactRowData[] = []
/** Every saved Ethereum address, so a typed one is found among them. */
const ALL_WALLETS = Number.POSITIVE_INFINITY

const same = (a?: string | null, b?: string | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase()

/**
 * What the field holds: nothing, a full address, an unfinished one, hex too long for one, or a
 * name, @tag or ENS name.
 */
function fieldKind(text: string): "empty" | "address" | "partial" | "overlong" | "name" {
  if (!text) return "empty"
  if (isAddress(text, { strict: false })) return "address"
  if (/^0x[0-9a-f]*$/i.test(text)) return text.length < ADDRESS_LENGTH ? "partial" : "overlong"
  return "name"
}

/**
 * New payment: one field for a name, @tag, ENS name or wallet address, with the people paid lately
 * and a paylink while it is empty, and one result for what it holds. Each result hands over to the
 * flow that already pays it: a friend to the contact's pay screen, an address to Withdraw.
 */
export function SendScreen() {
  const navigate = useNavigate()
  const guard = useActionGuard()
  const back = useBack("/payments")
  const phone = usePhoneLayout()
  const session = useSession()
  const { contactActivity, device, page } = session
  const { contacts, hydrated, failed } = useContactDirectory()
  const [query, setQuery] = useState("")
  const typed = query.trim()
  const kind = fieldKind(typed)

  const sources = useStore(contactActivity)
  const latest = useMemo(() => recentPeople(contacts, sources, RECENT_COUNT), [contacts, sources])
  const ready = (hydrated || failed) && !!sources.hydrated
  // The first complete order stays for this visit, though discovery finds more while it is open.
  const [held, setHeld] = useState({ session, rows: NO_ROWS })
  const shown = held.session === session ? held.rows : NO_ROWS
  const recent = ready ? holdOrder(shown, latest, contacts, RECENT_COUNT) : latest
  if (ready && (held.session !== session || recent !== held.rows))
    setHeld({ session, rows: recent })

  // "first-use" fronts the paylink until the user hides it.
  const [info, setInfo] = useState<"first-use">()
  const deps = usePaylinkDeps()
  // Undefined while the allowance read is in flight.
  const [voucher, setVoucher] = useState<boolean>()
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    setVoucher(undefined)
    if (!deps) return
    let stale = false
    void voucherAvailable(deps).then((ok) => !stale && setVoucher(ok))
    return () => {
      stale = true
    }
  }, [deps])

  const newLink = () => navigate("/links/new")
  const sendPaylink = () =>
    guard("link", () => (device.get().hidePaylinkInfo ? newLink() : setInfo("first-use")), {
      hold: false,
    })
  const requestLink = () => guard("receive", () => navigate("/receive"), { hold: false })
  const payFriend = (id: string) =>
    guard("send", () => navigate(`/contacts/${encodeURIComponent(id)}/send`), { hold: false })
  const askFriend = (id: string) =>
    guard(
      "receive",
      () =>
        navigate(`/contacts/${encodeURIComponent(id)}`, {
          state: { compose: "request" } satisfies ContactLocationState,
        }),
      { hold: false },
    )
  const withdraw = (entry: WithdrawFlowEntry) =>
    guard(
      "withdraw",
      () => navigate("/withdraw", { state: { withdraw: entry } satisfies WithdrawLocationState }),
      { hold: false },
    )
  const payWallet = (c: Pick<ContactRowData, "address" | "name" | "addressKind" | "provider">) =>
    withdraw({
      recipient: c.address as Address,
      name: c.name,
      atAmount: true,
      ...(contactKindOf(c) === "app" && { etherfi: true }),
    })

  const ens = useEnsAddress(kind === "name" ? typed : "", page.ensAddress)
  const tagQuery = kind === "name" && !ens.name ? typed : ""
  const inline = useInlineContactSearch(contacts, tagQuery)
  const matches = useMemo(
    () => (tagQuery ? filterContacts(contacts, tagQuery).slice(0, MATCH_COUNT) : []),
    [contacts, tagQuery],
  )
  const friendTags = useMemo(
    () => matches.filter((c) => contactKindOf(c) === "friend").map((c) => c.tag),
    [matches],
  )
  const notUpgraded = useNotUpgradedTags(friendTags)

  const paylinkLine = <StableCopy variants={PAYLINK_LINE} shown={shownVariant(voucher)} />
  const otherWays = (instead: boolean) => (
    <section className={styles.section}>
      <SectionHeader title={copy.otherWays} />
      <MenuList ariaLabel={copy.otherWays}>
        <MenuListRow
          icon="link"
          iconTone="brand"
          title={instead ? copy.paylink.instead : copy.paylink.send}
          subtitle={paylinkLine}
          onClick={sendPaylink}
        />
        <MenuListRow
          icon="link"
          iconTone="brand"
          title={copy.requestLink.title}
          subtitle={copy.requestLink.subtitle}
          onClick={requestLink}
        />
      </MenuList>
    </section>
  )

  const friendRow = (id: string, tag: string, title: string, stale: boolean) => (
    <SearchResultRow
      key={id}
      variant="card"
      testId="new-payment-result"
      title={title}
      subtitle={fmt(copy.friend, { tag })}
      leading={<ContactAvatar kind="friend" name={tag} />}
      rating={
        stale ? (
          <StatusBadge label={recipientNotUpgradedCopy.badge} badgeStyle="pending" />
        ) : (
          <PrivacyRating tones={["clear", "clear", "clear"]} label={badgeCopy.level.High} />
        )
      }
      actions={
        <>
          <PillButton label={copy.actions.request} size="md" onClick={() => askFriend(id)} />
          <PillButton
            label={copy.actions.send}
            size="md"
            tone="brand"
            onClick={() => payFriend(id)}
          />
        </>
      }
    />
  )

  const results = (): ReactNode => {
    if (kind === "partial")
      return <p className={styles.hint}>{fmt(copy.keepGoing, { n: typed.length })}</p>
    if (kind === "overlong") return otherWays(false)
    if (kind === "address")
      return (
        <AddressResult address={getAddress(typed)} onSend={withdraw} otherWays={otherWays(true)} />
      )
    if (ens.name) {
      if (ens.state === "found" && ens.address)
        return (
          <AddressResult
            address={ens.address}
            ensName={ens.name}
            onSend={withdraw}
            otherWays={otherWays(true)}
          />
        )
      return (
        <>
          <p className={styles.hint}>{ensCopy.address.ens[ens.state ?? "error"]}</p>
          {ens.state !== "resolving" && otherWays(true)}
        </>
      )
    }
    const panel = inline.panel
    const rows = matches.map((c) =>
      contactKindOf(c) === "friend" ? (
        friendRow(c.id, c.tag, contactDisplayName(c), notUpgraded.has(c.tag.toLowerCase()))
      ) : (
        <AddressResult
          key={c.id}
          address={getAddress(c.address)}
          onSend={withdraw}
          onPay={() => payWallet(c)}
        />
      ),
    )
    const missed = panel.kind === "no-user-found" || panel.kind === "reserved"
    return (
      <>
        {(rows.length > 0 || panel.kind !== "none") && (
          <div className={styles.results}>
            {rows}
            {panel.kind === "looking-up" && (
              <SearchResultRow
                variant="card"
                title={copy.lookingUp}
                subtitle={`@${panel.tag}`}
                leading={<ContactAvatar kind="friend" name={panel.tag} />}
              />
            )}
            {panel.kind === "add-offer" && friendRow(panel.tag, panel.tag, `@${panel.tag}`, false)}
            {panel.kind === "not-upgraded" && (
              <SearchResultRow
                variant="card"
                testId="new-payment-result"
                title={recipientNotUpgradedCopy.title(panel.tag)}
                subtitle={recipientNotUpgradedCopy.searchSubtitle}
                leading={<ContactAvatar kind="friend" name={panel.tag} />}
                rating={<StatusBadge label={recipientNotUpgradedCopy.badge} badgeStyle="pending" />}
                onClick={() => navigate(`/contacts/${encodeURIComponent(panel.tag)}`)}
              />
            )}
            {missed && (
              <SearchResultRow
                variant="card"
                testId="new-payment-not-found"
                title={fmt(panel.kind === "reserved" ? copy.reserved : copy.notFound, {
                  tag: panel.tag,
                })}
                subtitle={panel.kind === "reserved" ? copy.reservedHint : copy.notFoundHint}
                leading={<ContactAvatar kind="wallet" name="?" />}
              />
            )}
          </div>
        )}
        {(missed || (rows.length === 0 && panel.kind === "none")) && otherWays(false)}
      </>
    )
  }

  return (
    <div
      className={styles.page}
      data-empty={kind === "empty" || undefined}
      data-testid="new-payment"
    >
      <div className={styles.who}>
        <PageHeader title={copy.title} back={{ label: copy.back, onClick: back }} />
        <SearchField
          variant="pill"
          className={styles.field}
          placeholder={copy.field}
          aria-label={copy.field}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          trailing={
            query ? (
              <PillButton label={copy.clear} size="md" onClick={() => setQuery("")} />
            ) : (
              <PillButton
                label={copy.paste}
                size="md"
                onClick={() =>
                  void navigator.clipboard.readText().then(
                    (text) => setQuery(text.trim()),
                    (e: unknown) => console.warn(e),
                  )
                }
              />
            )
          }
        />
      </div>
      {kind === "empty" ? (
        <>
          {recent.length > 0 && (
            <section className={`${styles.section} ${ready ? "" : styles.pending}`}>
              <SectionHeader title={copy.recent} />
              <AvatarStrip
                ariaLabel={copy.recent}
                items={recent.map((c) => {
                  const l1 = c.addressKind === "ethereum-l1"
                  return {
                    id: c.id,
                    label: l1 ? c.name : contactDisplayName(c),
                    avatar: l1 ? (
                      <ContactKindAvatar contact={c} name={c.name} size={56} />
                    ) : (
                      <ContactAvatar kind="friend" name={c.tag} size={56} />
                    ),
                    onClick: () => (l1 ? payWallet(c) : payFriend(c.id)),
                  }
                })}
              />
            </section>
          )}
          <section className={styles.section}>
            <SectionHeader title={copy.noAddress} />
            <MenuList ariaLabel={copy.noAddress}>
              <MenuListRow
                icon="link"
                iconTone="brand"
                title={phone ? copy.paylink.send : copy.paylink.title}
                subtitle={paylinkLine}
                onClick={sendPaylink}
              />
              {phone && (
                <MenuListRow
                  icon="link"
                  iconTone="brand"
                  title={copy.requestLink.title}
                  subtitle={copy.requestLink.subtitle}
                  onClick={requestLink}
                />
              )}
            </MenuList>
          </section>
        </>
      ) : (
        results()
      )}
      {info && (
        <PaylinkInfoModal
          offerHide
          voucher={voucher}
          onClose={() => setInfo(undefined)}
          onGotIt={() => {
            setInfo(undefined)
            newLink()
          }}
        />
      )}
    </div>
  )
}

/**
 * One Ethereum address: the connected wallet, an ether.fi Cash account, a saved wallet or a new
 * one, each with what it can do. It is called new only when this wallet holds no record of it: not
 * saved, never a deposit's funder, never withdrawn to.
 */
function AddressResult({
  address,
  ensName,
  onSend,
  onPay,
  otherWays,
}: {
  address: Address
  ensName?: string
  onSend: (entry: WithdrawFlowEntry) => void
  /** A saved contact's own way to pay it, in place of a plain send. */
  onPay?: () => void
  otherWays?: ReactNode
}) {
  const navigate = useNavigate()
  const guard = useActionGuard()
  const session = useSession()
  const saved = useSavedL1Wallets(ALL_WALLETS)
  const match = saved.find((w) => same(w.address, address))
  const { account, walletName } = useL1Wallet()
  const connected = same(account, address)
  const savedApp = !!match && isEtherfiContact(match.entry)
  const verdict = useEtherfiAddressVerdict(savedApp || connected ? null : address)
  const etherfiOffered = useEtherfiAvailable() !== false
  const app = etherfiOffered && (savedApp || isEtherfiCash(verdict.kind))
  const entry = match?.entry
  const asRated = useMemo(
    () => [
      {
        address,
        entry: entry ?? ({ name: "", address, addressKind: "ethereum-l1" } satisfies Contact),
      },
    ],
    [address, entry],
  )
  const privacy = useWalletPrivacy(asRated).get(address.toLowerCase())
  const rating =
    privacy ?? (app ? contactRating({ addressKind: "ethereum-l1", address }, new Map()) : undefined)
  const { records } = useWithdrawals()
  const funders = useDepositFunders()
  const book = useStore(contactBook(session))
  // Known only once the book and the deposits have read.
  const fresh =
    book.loaded &&
    funders.read &&
    localVerdict(address.toLowerCase(), records, book.records, funders.addresses) === null
  const short = shortenAddressSm(address)
  const name = match?.name ?? ensName
  const send = () =>
    onPay
      ? onPay()
      : onSend({ recipient: address, name, atAmount: true, ...(app && { etherfi: true }) })

  const pill = (label: string, onClick: () => void, brand = false) => (
    <PillButton label={label} size="md" tone={brand ? "brand" : "neutral"} onClick={onClick} />
  )
  const [title, subtitle, actions, note] = connected
    ? [
        match?.name ?? walletName ?? short,
        fmt(copy.connected, { address: short }),
        <>
          {pill(copy.actions.deposit, () =>
            guard("deposit", () => navigate("/deposit"), { hold: false }),
          )}
          {pill(copy.actions.send, send, true)}
        </>,
        undefined,
      ]
    : app
    ? [
        match?.name ?? ETHERFI_CONTACT_NAME,
        fmt(copy.app, { address: short }),
        pill(
          copy.actions.topUp,
          () =>
            onSend({
              recipient: address,
              name: match?.name ?? ETHERFI_CONTACT_NAME,
              atAmount: true,
              etherfi: true,
            }),
          true,
        ),
        undefined,
      ]
    : name
    ? [name, fmt(copy.wallet, { address: short }), pill(copy.actions.send, send, true), undefined]
    : [
        short,
        fresh ? copy.newWallet : copy.walletOnly,
        pill(copy.actions.send, send, true),
        fresh ? copy.firstTime : undefined,
      ]
  return (
    <>
      <SearchResultRow
        variant="card"
        testId="new-payment-result"
        title={title}
        subtitle={subtitle}
        leading={
          app ? (
            <ContactKindAvatar
              contact={{ addressKind: "ethereum-l1", provider: ETHERFI_PROVIDER }}
              name={title}
            />
          ) : (
            <ContactAvatar kind="wallet" name={title} />
          )
        }
        rating={
          rating && (
            <PrivacyRating
              tones={[rating.ring.linked, rating.ring.activity, rating.ring.identity]}
              label={badgeCopy.level[rating.level]}
            />
          )
        }
        actions={actions}
        note={note}
      />
      {!connected && !app && otherWays}
    </>
  )
}
