import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { getAddress, isAddress, type Address } from "viem"
import { normalizeTag, upsertSavedL1WalletContact } from "@obsidion/front-core"
import { shortenAddressSm } from "@obsidion/wallet-features/shortenAddr"
import {
  GradientSpinner,
  InfoBox,
  MenuList,
  MenuListRow,
  PrivacyRating,
  SheetShell,
  Spinner,
  TextField,
} from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import { fmt } from "../../../lib/fmt"
import { errorMessage } from "../../../errors/catalog"
import { useContactDirectory } from "../../../session/contacts"
import { useSession } from "../../../session/session"
import { useSavedL1Wallets } from "../../../session/savedL1Wallets"
import { useWalletPrivacy } from "@obsidion/wallet-features/flows/useWalletPrivacy"
import { Modal } from "../../parts/Modal"
import badgeCopy from "@obsidion/wallet-features/PrivacyBadge.copy"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import {
  accountContacts,
  ETHERFI_CONTACT_NAME,
  ETHERFI_PROVIDER,
  isEtherfiCash,
} from "@obsidion/front-core"
import { useEtherfiAddressVerdict } from "@obsidion/wallet-features/flows/useEtherfiAddressVerdict"
import { contactRating } from "../contactKinds"
import { ContactKindAvatar } from "../ContactKindAvatar/ContactKindAvatar"
import { PrivacyRatedModal } from "../../parts/PrivacyBadge/PrivacyBadge"
import { useInlineContactSearch } from "@obsidion/wallet-features/flows/contacts/useInlineContactSearch"
import {
  contactSearchFlowDeps,
  openContactSearchFlow,
} from "@obsidion/wallet-features/flows/contacts/contactSearchFlow"
import { useScreenFlow } from "../../parts/useScreenFlow"
import {
  contactDisplayName,
  shouldResolveInline,
} from "@obsidion/wallet-features/contacts/contactsView"
import searchCopy from "@obsidion/wallet-features/contacts/RecipientSearch/RecipientSearch.copy"
import copy from "./AddContactSheet.copy"
import { l2ContactLabel } from "@obsidion/wallet-features/contactName"

type Added =
  | { kind: "friend"; tag: string }
  | { kind: "wallet"; address: Address; name: string; provider: string }

type Step = "choose" | "friend" | "wallet" | Added

/** Contacts' Add contact: a zk.money friend by @tag or an Ethereum address, then the new contact. */
export function AddContactSheet({
  onClose,
  initialAddress,
}: {
  onClose: () => void
  /** Opens on the external wallet step with this address filled in. */
  initialAddress?: Address
}) {
  const [step, setStep] = useState<Step>(initialAddress ? "wallet" : "choose")
  const phone = usePhoneLayout()
  const back = () => setStep("choose")
  const body =
    step === "choose" ? (
      <SheetShell title={copy.choose.title} lead={phone ? copy.choose.lead : undefined}>
        <MenuList ariaLabel={copy.choose.title}>
          <MenuListRow
            icon="at"
            title={copy.choose.friend}
            subtitle={copy.choose.friendHint}
            onClick={() => setStep("friend")}
            testId="add-contact-friend"
          />
          <MenuListRow
            icon="wallet"
            title={copy.choose.wallet}
            subtitle={copy.choose.walletHint}
            onClick={() => setStep("wallet")}
            testId="add-contact-wallet"
          />
        </MenuList>
      </SheetShell>
    ) : step === "friend" ? (
      <FriendStep onAdded={setStep} />
    ) : step === "wallet" ? (
      <WalletStep onAdded={setStep} initialAddress={initialAddress} />
    ) : (
      <AddedStep added={step} />
    )
  return (
    <Modal
      variant="create"
      label={copy.label}
      onBack={step === "friend" || step === "wallet" ? back : undefined}
      onClose={onClose}
    >
      {body}
    </Modal>
  )
}

function FriendStep({ onAdded }: { onAdded: (added: Added) => void }) {
  const navigate = useNavigate()
  const { contacts } = useContactDirectory()
  const [query, setQuery] = useState("")
  const session = useSession()
  const search = useScreenFlow({ query }, (latest) =>
    openContactSearchFlow(contactSearchFlowDeps(session), latest),
  )
  const inline = useInlineContactSearch(session, search, contacts, query)
  const tag = normalizeTag(query)
  const saved = tag
    ? contacts.find(
        (c): c is Extract<(typeof contacts)[number], { addressKind: "aztec-l2" }> =>
          c.addressKind === "aztec-l2" && c.tag === tag,
      )
    : undefined
  const panel = inline.panel
  const ownTag = useStore(session.identity, (s) => s.value?.handle)
  // Nothing else answers a typed @tag: the user's own, one the registry can't hold, or one whose
  // lookup waits out its delay.
  const unanswered = !!query.trim() && !saved && panel.kind === "none"
  const own = unanswered && !!ownTag && !!tag && tag === normalizeTag(ownTag)
  const waiting = unanswered && !own && shouldResolveInline(contacts, query, ownTag)
  const add = async (found: string) => {
    const result = await inline.save(found)
    if (result) onAdded({ kind: "friend", tag: found })
  }
  const rows = saved ? (
    <MenuListRow
      leading={<ContactKindAvatar contact={saved} name={l2ContactLabel(saved) ?? saved.tag} />}
      title={contactDisplayName(saved)}
      subtitle={copy.friend.saved}
      onClick={() => navigate(`/contacts/${encodeURIComponent(saved.id)}`)}
    />
  ) : own ? (
    <MenuListRow icon="person" title={searchCopy.own} subtitle={searchCopy.ownHint} />
  ) : unanswered && !waiting ? (
    <MenuListRow
      icon="user-unfollow"
      title={copy.friend.notFound}
      subtitle={copy.friend.notFoundHint}
    />
  ) : panel.kind === "looking-up" || waiting ? (
    <MenuListRow leading={<GradientSpinner size={28} />} title={copy.friend.lookingUp} />
  ) : panel.kind === "add-offer" ? (
    <MenuListRow
      leading={
        <ContactKindAvatar contact={{ addressKind: "aztec-l2" }} name={panel.tag} saved={false} />
      }
      title={`@${panel.tag}`}
      subtitle={copy.friend.network}
      value={inline.isSaving ? <Spinner size={16} /> : undefined}
      onClick={inline.isSaving ? undefined : () => void add(panel.tag)}
      testId="add-contact-result"
    />
  ) : panel.kind === "no-user-found" ? (
    <MenuListRow
      icon="user-unfollow"
      title={copy.friend.notFound}
      subtitle={copy.friend.notFoundHint}
    />
  ) : panel.kind === "reserved" ? (
    <MenuListRow
      icon="user-unfollow"
      title={fmt(copy.friend.reserved, { tag: panel.tag })}
      subtitle={copy.friend.reservedHint}
    />
  ) : panel.kind === "not-upgraded" ? (
    <MenuListRow
      icon="user-unfollow"
      title={recipientNotUpgradedCopy.title(panel.tag)}
      subtitle={recipientNotUpgradedCopy.searchSubtitle}
    />
  ) : panel.kind === "failed" ? (
    <MenuListRow icon="user-unfollow" title={errorMessage(new WalletError(panel.code))} />
  ) : null
  return (
    <SheetShell title={copy.friend.title} lead={copy.friend.lead} titleInset>
      <TextField
        label={copy.friend.field}
        value={query}
        onChange={setQuery}
        suffix={copy.friend.suffix}
        autoFocus
        error={inline.saveError || undefined}
        onSubmit={() => {
          if (panel.kind === "add-offer" && !inline.isSaving) void add(panel.tag)
        }}
        className="ww-autofocus"
      />
      {rows && <MenuList ariaLabel={copy.friend.results}>{rows}</MenuList>}
    </SheetShell>
  )
}

function WalletStep({
  onAdded,
  initialAddress = "",
}: {
  onAdded: (added: Added) => void
  initialAddress?: string
}) {
  const session = useSession()
  const [address, setAddress] = useState(initialAddress)
  const [name, setName] = useState("")
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const raw = address.trim()
  const target = raw && isAddress(raw) ? getAddress(raw) : null
  const verdict = useEtherfiAddressVerdict(session, target)
  const etherfi = isEtherfiCash(verdict.kind)
  const checking = verdict.kind === "checking"
  const label = etherfi ? ETHERFI_CONTACT_NAME : name.trim()
  const save = async () => {
    if (!target || !label || checking || saving) return
    setSaving(true)
    setFailed(false)
    const contacts = accountContacts(session)
    const provider = etherfi ? ETHERFI_PROVIDER : "manual"
    let stored = false
    try {
      await upsertSavedL1WalletContact(contacts, {
        address: target,
        name: label,
        provider,
        lastUsedAt: session.page.now(),
      })
      stored = (await contacts.all()).some((e) => {
        const w = e.l1Wallet
        return (
          e.addressKind === "ethereum-l1" &&
          e.address.toLowerCase() === target.toLowerCase() &&
          !!w &&
          (!w.deletedAt || (w.lastUsedAt ?? 0) > w.deletedAt)
        )
      })
    } catch (err) {
      console.warn(err)
    } finally {
      setSaving(false)
    }
    if (!stored) return setFailed(true)
    onAdded({ kind: "wallet", address: target, name: label, provider })
  }
  return (
    <SheetShell
      title={copy.wallet.title}
      lead={copy.wallet.lead}
      titleInset
      primary={{
        label: copy.wallet.add,
        onClick: () => void save(),
        disabled: !target || !label,
        loading: saving || (!!target && checking),
        testId: "add-contact-save",
      }}
    >
      <TextField
        label={copy.wallet.field}
        value={address}
        onChange={(value) => {
          setAddress(value)
          setFailed(false)
        }}
        onClear={() => setAddress("")}
        valid={!!target}
        error={raw && !target ? copy.wallet.invalid : failed ? copy.wallet.failed : undefined}
        autoFocus
        className="ww-autofocus"
      />
      {target && (
        <InfoBox tone="success" title={etherfi ? copy.wallet.etherfi : copy.wallet.valid}>
          {etherfi
            ? fmt(copy.wallet.etherfiBody, { name: ETHERFI_CONTACT_NAME })
            : copy.wallet.validBody}
        </InfoBox>
      )}
      <TextField
        label={copy.wallet.name}
        value={etherfi ? ETHERFI_CONTACT_NAME : name}
        onChange={setName}
        placeholder={copy.wallet.namePlaceholder}
        autoCapitalize="words"
        disabled={etherfi}
        onSubmit={() => void save()}
      />
    </SheetShell>
  )
}

function AddedStep({ added }: { added: Added }) {
  const navigate = useNavigate()
  const rated = useWalletPrivacy(useSession(), useSavedL1Wallets(Number.POSITIVE_INFINITY))
  const friend = added.kind === "friend"
  const kind = friend
    ? { addressKind: "aztec-l2" as const, address: "" }
    : { addressKind: "ethereum-l1" as const, provider: added.provider, address: added.address }
  const rating = contactRating(kind, rated)
  const title = friend ? `@${added.tag}` : added.name
  const [explaining, setExplaining] = useState(false)
  return (
    <SheetShell hero="added" title={copy.added.title} lead={fmt(copy.added.lead, { name: title })}>
      <MenuList ariaLabel={copy.added.title}>
        <MenuListRow
          leading={<ContactKindAvatar contact={kind} name={friend ? added.tag : added.name} />}
          title={title}
          subtitle={friend ? `${added.tag}.zk.money` : shortenAddressSm(added.address)}
          action={
            rating ? (
              <PrivacyRating
                tones={[rating.ring.linked, rating.ring.activity, rating.ring.identity]}
                label={badgeCopy.meter[rating.level]}
                onClick={() => setExplaining(true)}
              />
            ) : undefined
          }
          onClick={() =>
            navigate(`/contacts/${encodeURIComponent(friend ? added.tag : added.address)}`)
          }
          testId="add-contact-open"
        />
      </MenuList>
      {explaining && (
        <PrivacyRatedModal
          {...(friend && { note: badgeCopy.friendNote })}
          onClose={() => setExplaining(false)}
        />
      )}
    </SheetShell>
  )
}
