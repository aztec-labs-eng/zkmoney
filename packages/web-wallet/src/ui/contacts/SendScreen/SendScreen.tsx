import { useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import type { Address } from "viem"
import { useStore } from "@obsidion/front-core/react"
import { UNREAD, type ContactRow as ContactRowData } from "@obsidion/front-core"
import {
  EmptyState,
  MenuList,
  MenuListRow,
  SecondaryPage,
  Section,
  SectionHeader,
} from "@obsidion/web-ds"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { useActionState, useActionVerdict } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { usePaylinkDeps } from "@obsidion/wallet-features/flows/paylink/usePaylinkDeps"
import { selectNewLinkVoucher } from "@obsidion/wallet-features/paylink/newLinkVoucher"
import { holdOrder, recentPeople } from "@obsidion/wallet-features/contacts/recentPeople"
import copy from "@obsidion/wallet-features/contacts/SendScreen/SendScreen.copy"
import { contactKindOf } from "../contactKinds"
import { WithdrawFlow } from "../../withdraw/WithdrawFlow/WithdrawFlow"
import { useBridgeOutRoutes } from "../../withdraw/useWithdrawChains"
import type { WithdrawFlowEntry } from "@obsidion/wallet-features/withdrawEntry"
import { useContactDirectory } from "../../../session/contacts"
import { useSession } from "../../../session/session"
import type { WithdrawLocationState } from "../../../session/routeStates"
import { PaylinkInfoModal } from "../../paylink/PaylinkInfoModal"
import { useBack } from "../../parts/hooks"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { ContactList, useContactListFacts } from "../ContactList/ContactList"
import { RecipientSearch } from "../RecipientSearch/RecipientSearch"
import styles from "./SendScreen.module.css"

const RECENT_COUNT = 4
const NO_ROWS: readonly ContactRowData[] = []

/** Send entry: search a @tag or paste an address, send with a link, or pick someone recent. */
export function SendScreen() {
  const navigate = useNavigate()
  const back = useBack("/")
  const { contacts, hydrated, failed } = useContactDirectory()
  const session = useSession()
  const { contactActivity, device, voucherAvailable } = session
  const sources = useStore(contactActivity)
  const [query, setQuery] = useState("")
  const searching = !!query.trim()
  const { rated, notUpgraded } = useContactListFacts()
  const latest = useMemo(() => recentPeople(contacts, sources, RECENT_COUNT), [contacts, sources])
  const ready = (hydrated || failed) && !!sources.hydrated
  // The first complete order stays for this visit, though discovery finds more while it is open.
  const [held, setHeld] = useState({ session, rows: NO_ROWS })
  const shown = held.session === session ? held.rows : NO_ROWS
  const recent = ready ? holdOrder(shown, latest, contacts, RECENT_COUNT) : latest
  if (ready && (held.session !== session || recent !== held.rows))
    setHeld({ session, rows: recent })
  // Hidden until its order is known, so it never moves under a finger.
  const pending = ready ? "" : styles.pending
  // "first-use" fronts the link until the user hides it.
  const [info, setInfo] = useState<"first-use">()
  const newLink = () => navigate("/links/new")
  const openLink = () => (device.get().hidePaylinkInfo ? newLink() : setInfo("first-use"))
  const deps = usePaylinkDeps(session)
  // Undefined while this visit's allowance read is in flight.
  const voucher = useStore(deps ? voucherAvailable : UNREAD, selectNewLinkVoucher)
  const withdrawOpen = useActionVerdict(session, "withdraw", session.page.demo.active()) === "open"
  const bridge = useBridgeOutRoutes()
  const [withdrawTo, setWithdrawTo] = useState<WithdrawFlowEntry>()
  const guard = useScreenFlow(
    {
      state: useActionState(session, session.page.demo.active()),
      page: session.page,
      openMigrationDialog,
    },
    openActionGuard,
  ).press

  const sendToAddress = (recipient: Address, etherfi: boolean, name?: string) =>
    guard("withdraw", () =>
      navigate("/withdraw", {
        state: {
          withdraw: {
            recipient,
            atAmount: true,
            ...(name !== undefined && { name }),
            ...(etherfi && { etherfi: true }),
          },
        } satisfies WithdrawLocationState,
      }),
    )
  // An Ethereum contact opens the withdrawal to it over this page, or through the route's gate when
  // it waits on something first; everyone else, a typed @tag included, opens Send to them.
  const pick = (c: ContactRowData) => {
    if (c.addressKind !== "ethereum-l1") {
      navigate(`/contacts/${encodeURIComponent(c.id)}/send`)
      return
    }
    const etherfi = contactKindOf(c) === "app"
    if (!withdrawOpen) return sendToAddress(c.address as Address, etherfi, c.name)
    setWithdrawTo({
      recipient: c.address as Address,
      name: c.name,
      atAmount: true,
      ...(etherfi && { etherfi: true }),
    })
  }

  return (
    <SecondaryPage title={copy.title} back={{ label: copy.back, onClick: back }} width="wide">
      <div className={styles.page}>
        <RecipientSearch
          query={query}
          onQuery={setQuery}
          rated={rated}
          onContact={pick}
          onTag={(tag) => navigate(`/contacts/${encodeURIComponent(tag)}/send`)}
          onAddress={sendToAddress}
          onLink={openLink}
        />
        {!searching && (
          <>
            <MenuList ariaLabel={copy.paylink}>
              <MenuListRow
                icon="link"
                title={copy.paylink}
                subtitle={copy.paylinkLine}
                onClick={openLink}
              />
            </MenuList>
            <Section className={styles.contacts}>
              <SectionHeader
                title={copy.recent}
                tone="muted"
                action={{ label: copy.seeAll, onClick: () => navigate("/contacts") }}
              />
              {recent.length === 0 ? (
                <div className={pending}>
                  <EmptyState body={copy.empty} />
                </div>
              ) : (
                <div className={pending}>
                  <ContactList
                    label={copy.contacts}
                    contacts={recent}
                    notUpgraded={notUpgraded}
                    rated={rated}
                    onOpen={pick}
                  />
                </div>
              )}
            </Section>
          </>
        )}
      </div>
      {withdrawTo && bridge.routesKnown && (
        <WithdrawFlow
          entry={withdrawTo}
          routes={bridge.routes}
          l1ChainId={session.page.config.l1ChainId}
          onClose={() => setWithdrawTo(undefined)}
        />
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
    </SecondaryPage>
  )
}
