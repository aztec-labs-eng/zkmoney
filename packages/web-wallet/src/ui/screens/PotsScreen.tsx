import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { GroupLedgerStore, RequestStorage, type PaymentRequest } from "@obsidion/front-core"
import {
  GlassCircleButton,
  GradientText,
  Icon,
  IconCircle,
  PrimaryGradientButton,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { groupRow, type GroupRow } from "../../features/group/groupRows"
import { listGroups, normalizeTag, type GroupRecord } from "../../features/group/groupStore"
import { syncGroupsFromRequests } from "../../features/group/groupSync"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import {
  forgetLink,
  listLinkRecords,
  type LinkRecord,
  type LinkRecordFlavor,
} from "../../features/paylink/linkRecords"
import { isSharedLink, linkRowDetail, useLinkTotals } from "../../features/paylink/linkTotals"
import {
  pendingPotRows,
  pendingPotSubtitle,
  pendingPotTitle,
  sharedPotLinks,
} from "../../features/paylink/pendingPots"
import { loadPotDraft } from "../../features/paylink/potDraft"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"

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

/** Groups & Links: every group, pot and payment link this browser holds, newest first, tap to
 *  reopen. A pot carries its live escrow balance, read in the background; a group holds no money,
 *  so it carries the viewer's own position in it. */
export function PotsScreen() {
  const navigate = useNavigate()
  const [stored, setStored] = useState<LinkRecord[]>(() => listLinkRecords(accountLocalStorage))
  const [requests, setRequests] = useState<PaymentRequest[]>([])
  const [groups, setGroups] = useState<GroupRecord[]>(() => listGroups(accountLocalStorage))
  const [groupRows, setGroupRows] = useState<GroupRow[]>([])
  const draft = loadPotDraft(accountLocalStorage)
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const myTag = normalizeTag(loadWalletIdentity()?.handle ?? "")

  // An invite, and later the created pot's own message, are the only trace a member has before
  // they open the link, so the list reads them alongside this browser's own index. A group's
  // roster arrives the same way, so the same read keeps the group index current.
  useEffect(() => {
    const read = () =>
      void RequestStorage.get()
        .list()
        .then((rows) => {
          setRequests(rows)
          setGroups(syncGroupsFromRequests(accountLocalStorage, rows))
        })
        .catch(() => setRequests([]))
    read()
    return RequestStorage.get().subscribe(read)
  }, [])

  // Each group's line is its viewer's own position in it, which is a ledger read per group.
  useEffect(() => {
    let cancelled = false
    const read = async () => {
      const rows = await Promise.all(
        groups.map(async (group) => {
          const ledger = await GroupLedgerStore.get(webStorage)
            .list(group.groupId)
            .catch(() => undefined)
          return groupRow(group, ledger, decimals, myTag)
        }),
      )
      if (!cancelled) setGroupRows(rows)
    }
    void read()
    const unsubscribe = GroupLedgerStore.get(webStorage).subscribe(() => void read())
    return () => {
      cancelled = true
      unsubscribe()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups.map((g) => g.groupId).join("|"), decimals, myTag])

  const pending = pendingPotRows(requests)
  // A group whose invite is still unanswered shows as the invite, not as a group: joining is what
  // puts this wallet in it.
  const unanswered = new Set(pending.filter((r) => r.state === "invited").map((r) => r.draftId))
  // A pot delivered in chat is real before this device has opened it. Opening records it locally,
  // and the two dedupe by fragment, so it never shows twice.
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
  const records = [...stored, ...delivered].sort((a, b) => b.createdAt - a.createdAt)
  const totals = useLinkTotals(records)
  const shared = records.filter(isSharedLink)
  const plain = records.filter((r) => !isSharedLink(r))

  const remove = (fragment: string) => {
    forgetLink(accountLocalStorage, fragment)
    setStored(listLinkRecords(accountLocalStorage))
  }

  const visibleGroups = groupRows.filter((g) => !unanswered.has(g.groupId))
  // A joined group needs nothing created, so its invite row has nothing left to say.
  const held = new Set(groupRows.map((g) => g.groupId))
  const visiblePending = pending.filter(
    (r) => r.kind !== "group" || r.state === "invited" || !held.has(r.draftId),
  )

  /** A row leads with what its members call it, and falls back to what kind of thing it is. */
  const rowTitle = (r: LinkRecord) => {
    const head = r.name ?? FLAVOR_LABELS[r.flavor]
    const detail = linkRowDetail(r, totals.get(r.fragment), decimals)
    return detail ? `${head} · ${detail}` : head
  }

  const row = (r: LinkRecord) => (
    <div key={r.fragment} className="ww-links__row">
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-links__main"
        onClick={() => navigate(recordPath(r))}
      >
        <IconCircle name={FLAVOR_ICONS[r.flavor]} />
        <span className="ww-links__text">
          <span className="ww-links__title">{rowTitle(r)}</span>
          <span className="ww-links__sub">
            {r.role === "created" ? "Created" : "Opened"}{" "}
            {new Date(r.createdAt).toLocaleDateString()}
          </span>
        </span>
      </button>
      <GlassCircleButton size={32} ariaLabel="Remove from list" onClick={() => remove(r.fragment)}>
        <Icon name="x" size={12} color="var(--text-secondary)" />
      </GlassCircleButton>
    </div>
  )

  return (
    <div className="ww-panel">
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          Groups &amp; Links
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
        <div className="ww-links__actions">
          {getConfig().splitLinksEnabled && (
            <>
              <PrimaryGradientButton title="New pot" onClick={() => navigate("/pots/new-pot")} />
              <PrimaryGradientButton
                title="New group"
                onClick={() => navigate("/pots/new-group")}
              />
            </>
          )}
          <PrimaryGradientButton title="New link" onClick={() => navigate("/pots/new-link")} />
        </div>

        {records.length === 0 &&
        !draft &&
        visiblePending.length === 0 &&
        visibleGroups.length === 0 ? (
          <div className="ww-empty">
            <span>
              Pots, groups and payment links you create or open show up here. The link is the only
              key to its funds. This list is stored in this browser.
            </span>
          </div>
        ) : (
          <>
            {(shared.length > 0 ||
              draft ||
              visiblePending.length > 0 ||
              visibleGroups.length > 0) && (
              <div className="ww-contacts__section">
                <span className="ww-contacts__label">Pots &amp; groups</span>
                <div className="ww-contacts__group">
                  {visiblePending.map((row) => (
                    <div key={row.requestId} className="ww-links__row">
                      <button
                        type="button"
                        className="zkm-btn-reset zkm-pressable ww-links__main"
                        onClick={() => navigate(`/pots/invite#${row.requestId}`)}
                      >
                        <IconCircle name="person" />
                        <span className="ww-links__text">
                          <span className="ww-links__title">
                            {pendingPotTitle(row)} · {row.state === "joined" ? "Joined" : "Invited"}
                          </span>
                          <span className="ww-links__sub">{pendingPotSubtitle(row)}</span>
                        </span>
                      </button>
                    </div>
                  ))}
                  {draft && (
                    <div className="ww-links__row">
                      <button
                        type="button"
                        className="zkm-btn-reset zkm-pressable ww-links__main"
                        onClick={() => navigate("/pots/new-pot")}
                      >
                        <IconCircle name="person" />
                        <span className="ww-links__text">
                          <span className="ww-links__title">
                            {draft.name ?? "Pot"} · {draft.members.length + 1} members
                          </span>
                          <span className="ww-links__sub">Yours to start once members join</span>
                        </span>
                      </button>
                    </div>
                  )}
                  {visibleGroups.map((g) => (
                    <div key={g.groupId} className="ww-links__row">
                      <button
                        type="button"
                        className="zkm-btn-reset zkm-pressable ww-links__main"
                        onClick={() => navigate(`/groups#${g.groupId}`)}
                      >
                        <IconCircle name="person" />
                        <span className="ww-links__text">
                          <span className="ww-links__title">
                            {g.title} · {g.detail}
                          </span>
                          <span className="ww-links__sub">
                            {g.memberCount} members · {new Date(g.createdAt).toLocaleDateString()}
                          </span>
                        </span>
                      </button>
                    </div>
                  ))}
                  {shared.map(row)}
                </div>
              </div>
            )}
            {plain.length > 0 && (
              <div className="ww-contacts__section">
                <span className="ww-contacts__label">Payment links</span>
                <div className="ww-contacts__group">{plain.map(row)}</div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
