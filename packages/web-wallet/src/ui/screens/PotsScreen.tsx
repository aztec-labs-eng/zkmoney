import { useEffect, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { money, type PaymentRequest } from "@obsidion/front-core"
import { Card, GlassCircleButton, Icon, IconCircle, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { GroupAvatar, GroupListRows, GroupPage } from "../../features/group/GroupListRows"
import { useGroupPotFragments } from "../../features/group/groupPot"
import {
  GROUP_RECORDS_KEY,
  hasLeftGroup,
  listGroups,
  type GroupRecord,
} from "../../features/group/groupStore"
import { syncGroupsFromRequests } from "../../features/group/groupSync"
import {
  forgetLink,
  LINK_RECORDS_KEY,
  listLinkRecords,
  type LinkRecord,
  type LinkRecordFlavor,
} from "../../features/paylink/linkRecords"
import {
  isSharedLink,
  linkRowDetail,
  useLinkTotals,
  type LinkTotal,
} from "../../features/paylink/linkTotals"
import {
  pendingPotRows,
  pendingPotSubtitle,
  pendingPotTitle,
  sharedPotLinks,
} from "../../features/paylink/pendingPots"
import { loadPotDraft } from "../../features/paylink/potDraft"
import { decodeSplitFragment } from "../../features/paylink/splitLink"
import {
  accountLocalStorage,
  accountNamespacedKey,
} from "../../platform/storage/accountLocalStorage"
import { walletStorage } from "../../platform/storage/walletStorage"
import { useBack } from "../hooks"
import { session } from "../../platform/session"

const FLAVOR_LABELS: Record<LinkRecordFlavor, string> = {
  direct: "Payment link",
  email: "Email link",
  split: "Pot",
}

const FLAVOR_ICONS: Record<LinkRecordFlavor, string> = {
  direct: "link",
  email: "mail",
  split: "person",
}

/** Pots reopen inside the shell; payment links reopen on the shared /link surface. */
function recordPath(r: LinkRecord): string {
  return r.flavor === "split" ? `/pots/pot#${r.fragment}` : `/link#${r.fragment}`
}

function potGoal(fragment: string): bigint | undefined {
  try {
    return decodeSplitFragment(fragment).potGoal
  } catch {
    return undefined
  }
}

/** A pot row's second line: where it stands against its goal, else its stored detail. */
function potRowSub(r: LinkRecord, total: LinkTotal | undefined, decimals: number): string {
  if (!total || total.state === "unsynced") return r.detail
  if (total.state === "settled") return total.settledLabel ?? r.detail
  const members = `${total.memberCount} members`
  const goal = potGoal(r.fragment)
  if (!goal) return members
  return total.balance >= goal
    ? "Goal reached · ready to pay out"
    : `${money(goal, decimals)} goal · ${members}`
}

/** One tappable card: avatar, two lines, and a trailing figure. */
function EntryRow({
  avatar,
  title,
  sub,
  trailing,
  onOpen,
}: {
  avatar: ReactNode
  title: string
  sub: string
  trailing?: ReactNode
  onOpen: () => void
}) {
  return (
    <Card radius={16} padding={12} className="ww-links__row">
      <button type="button" className="zkm-btn-reset zkm-pressable ww-links__main" onClick={onOpen}>
        {avatar}
        <span className="ww-links__text">
          <span className="ww-links__title" style={{ fontSize: 15 }}>
            {title}
          </span>
          <span className="ww-links__sub">{sub}</span>
        </span>
        {trailing}
      </button>
    </Card>
  )
}

/** Groups: every group, pot and payment link this browser holds, newest first, tap to reopen. A pot
 *  carries its live escrow balance, read in the background; a group holds no money, so it carries
 *  the viewer's own position in it. */
export function PotsScreen() {
  const navigate = useNavigate()
  const back = useBack("/")
  const [stored, setStored] = useState<LinkRecord[]>(() => listLinkRecords(accountLocalStorage))
  const [requests, setRequests] = useState<PaymentRequest[]>([])
  const [groups, setGroups] = useState<GroupRecord[]>(() => listGroups(accountLocalStorage))
  const draft = loadPotDraft(accountLocalStorage)
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const splitLinks = getConfig().splitLinksEnabled

  // An invite, and later the created pot's own message, are the only trace a member has before
  // they open the link, so the list reads them alongside this browser's own index. A group's
  // roster arrives the same way, so the same read keeps the group index current.
  useEffect(() => {
    const read = () =>
      void session().requests.all().then((rows) => [...rows])
        .then((rows) => {
          setRequests(rows)
          setGroups(syncGroupsFromRequests(accountLocalStorage, rows))
        })
        .catch(() => setRequests([]))
    read()
    return session().requests.view.subscribe(read)
  }, [])

  // A pot or roster this wallet's other device sent lands in these indexes with no request row.
  useEffect(
    () =>
      walletStorage.onCommit((ops) => {
        const keys = [LINK_RECORDS_KEY, GROUP_RECORDS_KEY].map(accountNamespacedKey)
        if (!ops.some(([key]) => keys.includes(key))) return
        setStored(listLinkRecords(accountLocalStorage))
        setGroups(listGroups(accountLocalStorage))
      }),
    [],
  )

  const pending = pendingPotRows(requests)
  // A group whose invite is still unanswered shows as the invite, not as a group: joining is what
  // puts this wallet in it.
  const unanswered = new Set(pending.filter((r) => r.state === "invited").map((r) => r.draftId))
  // A pot delivered in chat is real before this device has opened it. Opening records it locally,
  // and the two dedupe by fragment, so it never shows twice and a hidden one stays hidden.
  const known = new Set(stored.map((r) => r.fragment))
  const delivered: LinkRecord[] = sharedPotLinks(requests)
    .filter((l) => l.kind !== "group" && !known.has(l.fragment))
    .map((l) => ({
      fragment: l.fragment,
      flavor: "split" as const,
      role: "opened" as const,
      detail: "",
      name: l.name,
      createdAt: l.createdAt,
    }))
  const records = [...stored.filter((r) => !r.hidden), ...delivered].sort(
    (a, b) => b.createdAt - a.createdAt,
  )
  const totals = useLinkTotals(records)
  // A pot started in a group shows on the group's row, once that row shows.
  const inGroups = useGroupPotFragments(
    groups.filter((g) => !unanswered.has(g.groupId)).map((g) => g.groupId),
  )
  const shared = records.filter((r) => isSharedLink(r) && !inGroups.has(r.fragment))
  const plain = records.filter((r) => !isSharedLink(r))

  const remove = (fragment: string) => {
    forgetLink(accountLocalStorage, fragment)
    setStored(listLinkRecords(accountLocalStorage))
  }

  const visibleGroups = groups.filter((g) => !unanswered.has(g.groupId))
  // A joined group needs nothing created, so its invite row has nothing left to say; nor does a
  // group this device left.
  const held = new Set(groups.map((g) => g.groupId))
  const visiblePending = pending.filter(
    (r) =>
      r.kind !== "group" ||
      ((r.state === "invited" || !held.has(r.draftId)) &&
        !hasLeftGroup(accountLocalStorage, r.draftId)),
  )
  const groupPending = visiblePending.filter((r) => r.kind === "group")
  const potPending = visiblePending.filter((r) => r.kind !== "group")

  const potRow = (r: LinkRecord) => {
    const title = r.name ?? FLAVOR_LABELS[r.flavor]
    const total = totals.get(r.fragment)
    return (
      <EntryRow
        key={r.fragment}
        avatar={<GroupAvatar name={title} size={40} />}
        title={title}
        sub={potRowSub(r, total, decimals)}
        trailing={
          total?.state === "open" && (
            <span className="ww-links__title" style={{ fontSize: 15, fontWeight: 700 }}>
              {money(total.balance, decimals, { cents: true })}
            </span>
          )
        }
        onOpen={() => navigate(recordPath(r))}
      />
    )
  }

  const linkRow = (r: LinkRecord) => {
    const detail = linkRowDetail(r, totals.get(r.fragment), decimals)
    const head = r.name ?? FLAVOR_LABELS[r.flavor]
    return (
      <div key={r.fragment} className="ww-links__row">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-links__main"
          onClick={() => navigate(recordPath(r))}
        >
          <IconCircle name={FLAVOR_ICONS[r.flavor]} />
          <span className="ww-links__text">
            <span className="ww-links__title">{detail ? `${head} · ${detail}` : head}</span>
            <span className="ww-links__sub">
              {r.role === "created" ? "Created" : "Opened"}{" "}
              {new Date(r.createdAt).toLocaleDateString()}
            </span>
          </span>
        </button>
        <GlassCircleButton
          size={32}
          ariaLabel="Remove from list"
          onClick={() => remove(r.fragment)}
        >
          <Icon name="x" size={12} color="var(--text-secondary)" />
        </GlassCircleButton>
      </div>
    )
  }

  const pendingRow = (row: (typeof visiblePending)[number]) => {
    const title = pendingPotTitle(row)
    return (
      <EntryRow
        key={row.requestId}
        avatar={<GroupAvatar name={title} size={40} />}
        title={`${title} · ${row.state === "joined" ? "Joined" : "Invited"}`}
        sub={pendingPotSubtitle(row)}
        onOpen={() => navigate(`/pots/invite#${row.requestId}`)}
      />
    )
  }

  const empty =
    records.length === 0 && !draft && visiblePending.length === 0 && visibleGroups.length === 0

  return (
    <GroupPage title="Groups" onBack={back}>
      {empty ? (
        <div className="ww-empty">
          <span>
            Groups, pots and payment links you create or open show up here. The link is the only key
            to its funds. This list is stored in this browser.
          </span>
        </div>
      ) : (
        <>
          {(groupPending.length > 0 || visibleGroups.length > 0) && (
            <div className="ww-contacts__section" style={{ gap: 10 }}>
              <span className="ww-pot-eyebrow">Groups</span>
              {groupPending.map(pendingRow)}
              <GroupListRows groups={visibleGroups} />
            </div>
          )}
          {(shared.length > 0 || draft || potPending.length > 0) && (
            <div className="ww-contacts__section" style={{ gap: 10, marginTop: 8 }}>
              <span className="ww-pot-eyebrow">Pots</span>
              {potPending.map(pendingRow)}
              {draft && (
                <EntryRow
                  avatar={<GroupAvatar name={draft.name ?? "Pot"} size={40} />}
                  title={draft.name ?? "Pot"}
                  sub={`${draft.members.length + 1} members · Yours to start once members join`}
                  onOpen={() => navigate("/pots/new-pot")}
                />
              )}
              {shared.map(potRow)}
            </div>
          )}
          {plain.length > 0 && (
            <div className="ww-contacts__section" style={{ marginTop: 8 }}>
              <span className="ww-pot-eyebrow">Payment links</span>
              <div className="ww-contacts__group">{plain.map(linkRow)}</div>
            </div>
          )}
        </>
      )}
      <div style={{ flex: 1 }} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        {splitLinks ? (
          <>
            <PrimaryGradientButton title="New group" onClick={() => navigate("/pots/new-group")} />
            <PrimaryGradientButton
              title="New pot"
              buttonStyle="dark"
              onClick={() => navigate("/pots/new-pot")}
            />
          </>
        ) : (
          <PrimaryGradientButton
            title="New link"
            style={{ gridColumn: "1 / -1" }}
            onClick={() => navigate("/pots/new-link")}
          />
        )}
      </div>
    </GroupPage>
  )
}
