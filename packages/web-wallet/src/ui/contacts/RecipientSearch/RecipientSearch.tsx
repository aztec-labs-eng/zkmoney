import { useMemo, useRef } from "react"
import { getAddress, isAddress, type Address } from "viem"
import { bestEffort } from "@obsidion/core/errors"
import { WalletError } from "@obsidion/core/errors"
import { isEtherfiCash, normalizeTag, type Contact, type ContactRow } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  GradientSpinner,
  Icon,
  IconCircle,
  ListRow,
  PrivacyRating,
  RowChevron,
  SearchField,
  SearchFieldButton,
  contactRowLabels,
} from "@obsidion/web-ds"
import badgeCopy from "@obsidion/wallet-features/PrivacyBadge.copy"
import { shortenAddressSm } from "@obsidion/wallet-features/shortenAddr"
import {
  filterContacts,
  shouldResolveInline,
  shownContactName,
  shownContactTag,
} from "@obsidion/wallet-features/contacts/contactsView"
import { useInlineContactSearch } from "@obsidion/wallet-features/flows/contacts/useInlineContactSearch"
import {
  contactSearchFlowDeps,
  openContactSearchFlow,
} from "@obsidion/wallet-features/flows/contacts/contactSearchFlow"
import { useEtherfiAddressVerdict } from "@obsidion/wallet-features/flows/useEtherfiAddressVerdict"
import { useWalletPrivacy } from "@obsidion/wallet-features/flows/useWalletPrivacy"
import type { WalletPrivacy } from "@obsidion/wallet-features/walletPrivacy"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import tagCopy from "@obsidion/wallet-features/contacts/TagSearchBar.copy"
import copy from "@obsidion/wallet-features/contacts/RecipientSearch/RecipientSearch.copy"
import { useContactDirectory } from "../../../session/contacts"
import { useSession } from "../../../session/session"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useMenuKeys } from "../../parts/useMenuKeys"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { contactRating } from "../contactKinds"
import { ContactKindAvatar } from "../ContactKindAvatar/ContactKindAvatar"
import styles from "./RecipientSearch.module.css"

/** A typed Ethereum address, as the rating reads a saved wallet. */
const typedWallet = (address: Address): Contact => ({
  name: "",
  address,
  addressKind: "ethereum-l1",
})

function Rating({ rating }: { rating: ReturnType<typeof contactRating> }) {
  if (!rating) return null
  return (
    <PrivacyRating
      tones={[rating.ring.linked, rating.ring.activity, rating.ring.identity]}
      label={badgeCopy.meter[rating.level]}
    />
  )
}

/**
 * A page's recipient search: a @tag, a contact's name or a pasted Ethereum address. While it holds
 * text, the results replace what the page shows under it: matching contacts, a registry @tag, the
 * typed address once it is checked, and the paylink when `onLink` is set.
 */
export function RecipientSearch({
  query,
  onQuery,
  rated,
  onContact,
  onTag,
  onAddress,
  onLink,
}: {
  query: string
  onQuery: (query: string) => void
  /** Each saved wallet's privacy, by lowercase address. */
  rated: ReadonlyMap<string, WalletPrivacy>
  onContact: (contact: ContactRow) => void
  onTag: (tag: string) => void
  onAddress: (address: Address, etherfi: boolean) => void
  onLink?: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const session = useSession()
  const { contacts } = useContactDirectory()
  const raw = query.trim()
  const addressLike = /^0x/i.test(raw)
  const target = addressLike && isAddress(raw) ? getAddress(raw) : null
  const tagQuery = addressLike ? "" : query
  const search = useScreenFlow({ query: tagQuery }, (latest) =>
    openContactSearchFlow(contactSearchFlowDeps(session), latest),
  )
  const inline = useInlineContactSearch(session, search, contacts, tagQuery)
  const verdict = useEtherfiAddressVerdict(session, target)
  const typed = useMemo(
    () => (target ? [{ address: target, entry: typedWallet(target) }] : []),
    [target],
  )
  const typedRating = useWalletPrivacy(session, typed)
  const found = useMemo(() => {
    if (!raw) return []
    if (!addressLike) return filterContacts(contacts, query)
    const lower = raw.toLowerCase()
    return contacts.filter((c) => c.address.toLowerCase() === lower)
  }, [contacts, query, raw, addressLike])
  const panel = inline.panel
  const etherfi = isEtherfiCash(verdict.kind)
  const ownTag = useStore(session.identity, (s) => s.value?.handle)
  // Nothing else answers a typed @tag: the user's own, one the registry can't hold, or one whose
  // lookup waits out its delay.
  const unanswered = !addressLike && found.length === 0 && panel.kind === "none"
  const typedTag = normalizeTag(tagQuery)
  const own = unanswered && !!ownTag && !!typedTag && typedTag === normalizeTag(ownTag)
  const waiting = unanswered && !own && shouldResolveInline(contacts, tagQuery, ownTag)

  const paste = () =>
    void bestEffort(
      "unknown",
      navigator.clipboard.readText().then((text) => onQuery(text.trim())),
    )
  const clear = () => {
    inline.cancel()
    onQuery("")
    input.current?.focus()
  }

  const keys = useMenuKeys(results, { value: query, onClear: clear })

  const row = (key: string, onClick: () => void, content: React.ReactNode, label?: string) => (
    <button
      key={key}
      type="button"
      className="zkm-btn-reset ww-search__row"
      aria-label={label}
      onClick={onClick}
    >
      {content}
    </button>
  )

  return (
    <div className={styles.search}>
      <SearchField
        ref={input}
        size="lg"
        type="search"
        aria-label={copy.search}
        placeholder={copy.search}
        inputMode="search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={keys}
        trailing={
          query ? (
            <SearchFieldButton label={copy.clear} icon="close-line" iconOnly onClick={clear} />
          ) : (
            <SearchFieldButton label={copy.paste} icon="clipboard" onClick={paste} />
          )
        }
      />
      {raw && (
        <div
          ref={results}
          className={`zkm-menu-surface ww-search__results ${styles.results}`}
          role="region"
          aria-label={copy.results}
          data-testid="recipient-search-results"
        >
          {found.map((c) => {
            const { title, subtitle, initialSource } = contactRowLabels({
              tag: shownContactTag(c),
              name: shownContactName(c),
              isL1: c.addressKind === "ethereum-l1",
            })
            return row(
              c.id,
              () => onContact(c),
              <ListRow
                title={title}
                subtitle={subtitle}
                leading={<ContactKindAvatar contact={c} name={initialSource} />}
                trailing={
                  <span className={styles.trailing}>
                    <Rating rating={contactRating(c, rated)} />
                    <RowChevron />
                  </span>
                }
              />,
            )
          })}
          {target && found.length === 0 && verdict.kind === "checking" && (
            <div className="ww-search__row ww-search__row--static">
              <span className="ww-search__spinner">
                <GradientSpinner size={30} />
              </span>
              <span className="ww-search__status">{copy.checking}</span>
            </div>
          )}
          {target &&
            found.length === 0 &&
            verdict.kind !== "checking" &&
            row(
              target,
              () => onAddress(target, etherfi),
              <ListRow
                title={shortenAddressSm(target)}
                subtitle={
                  <span className={styles.checked}>
                    <Icon name="check" size={14} color="var(--accent-green)" />
                    {etherfi ? copy.etherfi : copy.wallet}
                  </span>
                }
                leading={
                  <ContactKindAvatar
                    contact={{ addressKind: "ethereum-l1", provider: undefined }}
                    name={target}
                  />
                }
                trailing={
                  <span className={styles.trailing}>
                    <Rating
                      rating={contactRating(
                        { addressKind: "ethereum-l1", address: target },
                        typedRating,
                      )}
                    />
                    <RowChevron />
                  </span>
                }
              />,
            )}
          {addressLike && !target && (
            <ListRow
              className="ww-search__row ww-search__row--static"
              title={copy.invalid}
              subtitle={copy.invalidHint}
              leading={<IconCircle name="wallet-line" glyphSize={20} />}
            />
          )}
          {own && (
            <ListRow
              className="ww-search__row ww-search__row--static"
              title={copy.own}
              subtitle={copy.ownHint}
              leading={<IconCircle name="person" glyphSize={24} />}
            />
          )}
          {unanswered && !own && !waiting && (
            <ListRow
              className="ww-search__row ww-search__row--static"
              title={tagCopy.notFound}
              subtitle={tagCopy.notFoundHint}
              leading={<IconCircle name="user-unfollow" glyphSize={24} />}
            />
          )}
          {(panel.kind === "looking-up" || waiting) && (
            <div className="ww-search__row ww-search__row--static">
              <span className="ww-search__spinner">
                <GradientSpinner size={30} />
              </span>
              <span className="ww-search__status">{tagCopy.lookingUp}</span>
            </div>
          )}
          {panel.kind === "add-offer" &&
            row(
              panel.tag,
              () => onTag(panel.tag),
              <ListRow
                title={`@${panel.tag}`}
                subtitle={tagCopy.zkMoney}
                leading={<IconCircle name="user-follow" glyphSize={24} />}
                trailing={
                  <span className={styles.trailing}>
                    {tagCopy.notContact}
                    <RowChevron />
                  </span>
                }
              />,
              fmt(tagCopy.open, { tag: panel.tag }),
            )}
          {panel.kind === "not-upgraded" &&
            row(
              panel.tag,
              () => onTag(panel.tag),
              <ListRow
                title={recipientNotUpgradedCopy.title(panel.tag)}
                subtitle={recipientNotUpgradedCopy.searchSubtitle}
                leading={<IconCircle name="user-unfollow" glyphSize={24} />}
                trailing={<RowChevron />}
              />,
              fmt(tagCopy.open, { tag: panel.tag }),
            )}
          {panel.kind === "no-user-found" && found.length === 0 && (
            <ListRow
              className="ww-search__row ww-search__row--static"
              title={tagCopy.notFound}
              subtitle={tagCopy.notFoundHint}
              leading={<IconCircle name="user-unfollow" glyphSize={24} />}
            />
          )}
          {panel.kind === "reserved" && (
            <ListRow
              className="ww-search__row ww-search__row--static"
              title={fmt(tagCopy.reserved, { tag: panel.tag })}
              subtitle={tagCopy.reservedHint}
              leading={<IconCircle name="user-unfollow" glyphSize={24} />}
            />
          )}
          {panel.kind === "failed" && (
            <div className="ww-search__row ww-search__row--static">
              <IconCircle name="user-unfollow" glyphSize={24} />
              <span className="ww-search__status">{errorMessage(new WalletError(panel.code))}</span>
            </div>
          )}
          {onLink &&
            row(
              "link",
              onLink,
              <ListRow
                title={copy.link}
                subtitle={copy.linkHint}
                leading={<IconCircle name="link" glyphSize={20} />}
                trailing={<RowChevron />}
              />,
            )}
        </div>
      )}
    </div>
  )
}
