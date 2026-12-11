import { useState } from "react"
import { useNavigate } from "react-router-dom"
import type { ContactRow as DirectoryRow } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  MenuList,
  MenuListRow,
  PrivacyRating,
  StatusBadge,
  contactRowLabels,
} from "@obsidion/web-ds"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import badgeCopy from "@obsidion/wallet-features/PrivacyBadge.copy"
import { useWalletPrivacy } from "@obsidion/wallet-features/flows/useWalletPrivacy"
import type { WalletPrivacy } from "@obsidion/wallet-features/walletPrivacy"
import { shownContactName, shownContactTag } from "@obsidion/wallet-features/contacts/contactsView"
import {
  contactListFlowDeps,
  openContactListFlow,
} from "@obsidion/wallet-features/flows/contacts/contactListFlow"
import { contactBook } from "../../../session/contacts"
import { useSavedL1Wallets } from "../../../session/savedL1Wallets"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { PrivacyRatedModal } from "../../parts/PrivacyBadge/PrivacyBadge"
import { contactRating } from "../contactKinds"
import { ContactKindAvatar } from "../ContactKindAvatar/ContactKindAvatar"

/** Every saved Ethereum address, so each row can be rated. */
const ALL_WALLETS = Number.POSITIVE_INFINITY

/** Each saved wallet's privacy and the friends still on an older version, for a list of contacts. */
export function useContactListFacts(): {
  rated: Map<string, WalletPrivacy>
  notUpgraded: ReadonlySet<string>
} {
  const session = useSession()
  const rated = useWalletPrivacy(session, useSavedL1Wallets(ALL_WALLETS))
  const list = useScreenFlow({}, () =>
    openContactListFlow(contactListFlowDeps(session, contactBook(session))),
  )
  const notUpgraded = useStore(list.state, (s) => s.notUpgraded)
  return { rated, notUpgraded }
}

/** Contacts as rows, each with its privacy rating, which opens the explainer, or its stale badge. */
export function ContactList({
  label,
  contacts,
  notUpgraded,
  rated,
  onOpen,
  isSaved = () => true,
}: {
  label: string
  contacts: readonly DirectoryRow[]
  notUpgraded: ReadonlySet<string>
  rated: ReadonlyMap<string, WalletPrivacy>
  /** Defaults to the contact's page. */
  onOpen?: (contact: DirectoryRow) => void
  /** Whether a row is a saved contact, which colors its avatar. Defaults to every row. */
  isSaved?: (contact: DirectoryRow) => boolean
}) {
  const navigate = useNavigate()
  const open = onOpen ?? ((c: DirectoryRow) => navigate(`/contacts/${encodeURIComponent(c.id)}`))
  // The explainer a row's rating opened, with a friend's note for a zk.money friend.
  const [explained, setExplained] = useState<"friend" | "wallet">()
  return (
    <>
      <MenuList ariaLabel={label}>
        {contacts.map((c) => {
          const { title, subtitle, initialSource } = contactRowLabels({
            tag: shownContactTag(c),
            name: shownContactName(c),
            isL1: c.addressKind === "ethereum-l1",
          })
          const rating = contactRating(c, rated)
          const stale = c.addressKind === "aztec-l2" && notUpgraded.has(c.tag.toLowerCase())
          return (
            <MenuListRow
              key={c.id}
              leading={<ContactKindAvatar contact={c} name={initialSource} saved={isSaved(c)} />}
              title={title}
              subtitle={subtitle}
              value={
                stale ? (
                  <StatusBadge label={recipientNotUpgradedCopy.badge} badgeStyle="pending" />
                ) : undefined
              }
              action={
                !stale && rating ? (
                  <PrivacyRating
                    tones={[rating.ring.linked, rating.ring.activity, rating.ring.identity]}
                    label={badgeCopy.meter[rating.level]}
                    onClick={() => setExplained(c.addressKind === "aztec-l2" ? "friend" : "wallet")}
                  />
                ) : undefined
              }
              onClick={() => open(c)}
            />
          )
        })}
      </MenuList>
      {explained && (
        <PrivacyRatedModal
          {...(explained === "friend" && { note: badgeCopy.friendNote })}
          onClose={() => setExplained(undefined)}
        />
      )}
    </>
  )
}
