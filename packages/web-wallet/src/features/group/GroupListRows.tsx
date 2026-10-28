import { useEffect, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { GroupLedgerStore } from "@obsidion/front-core"
import { Card, GradientInitialAvatar, ScreenNavBar } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { GroupPotStrip, useGroupPots, type GroupPotSummary } from "./groupPot"
import { groupRow, type GroupRow } from "./groupRows"
import { groupRoute } from "./groupManifest"
import { COUNT_WORDS } from "./groupSetup"
import { normalizeTag, type GroupRecord } from "./groupStore"

const ledgerStore = () => GroupLedgerStore.get(webStorage)

const JOINERS = new Set(["a", "an", "and", "of", "the"])

/** A word's initial, a spelled number as its digit. */
function initial(word: string): string {
  const n = COUNT_WORDS.indexOf(word.toLowerCase())
  return n > 0 && n < 10 ? String(n) : [...word][0]!
}

/** `LT` for "Lisbon trip", `5S` for "Five-a-side": the first two words' initials, else the first
 *  two letters. */
export function groupInitials(name: string): string {
  const words = name
    .split(/[\s-]+/)
    .filter((w) => /^\p{L}/u.test(w) && !JOINERS.has(w.toLowerCase()))
  if (words.length >= 2) return `${initial(words[0]!)}${initial(words[1]!)}`.toUpperCase()
  return [...(words[0] ?? name.trim())].slice(0, 2).join("").toUpperCase() || "?"
}

/** A pot gets its own strip when there is progress to show or approvals waiting on the viewer. */
const hasStrip = (pot: GroupPotSummary | undefined): pot is GroupPotSummary =>
  !!pot && !pot.ended && (!!pot.goal || pot.pendingApprovals > 0)

/** A group or pot's square avatar, keyed by its name so every screen paints it alike. */
export function GroupAvatar({ name, size }: { name: string; size: number }) {
  return (
    <GradientInitialAvatar
      name={name}
      initials={groupInitials(name)}
      size={size}
      style={{ borderRadius: Math.round(size * 0.28), fontWeight: 700, fontSize: size * 0.36 }}
    />
  )
}

/** A full-height group page: the bottom action sits under a spacer, as on a phone screen. */
export function GroupPage({
  title,
  onBack,
  children,
}: {
  title: string
  onBack: () => void
  children: ReactNode
}) {
  return (
    <div className="ww-pot-page">
      <section className="ww-pot-card ww-pot-card--fill" style={{ alignSelf: "stretch", gap: 14 }}>
        <ScreenNavBar title={title} leadingIcon="back" onLeading={onBack} />
        {children}
      </section>
    </div>
  )
}

/** The Groups list rows: each group's own position, and the strip of a pot started inside it. */
export function GroupListRows({ groups }: { groups: GroupRecord[] }) {
  const navigate = useNavigate()
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const myTag = normalizeTag(loadWalletIdentity()?.handle ?? "")
  const ids = groups.map((g) => g.groupId)
  const pots = useGroupPots(ids)
  const unshown = (groupId: string) => {
    const pot = pots.get(groupId)
    return !!pot && !pot.ended && !hasStrip(pot)
  }
  const [rows, setRows] = useState<GroupRow[]>(() =>
    groups.map((g) => groupRow(g, undefined, decimals, myTag, unshown(g.groupId))),
  )

  useEffect(() => {
    let cancelled = false
    const read = async () => {
      const next = await Promise.all(
        groups.map(async (group) => {
          const ledger = await ledgerStore()
            .list(group.groupId)
            .catch(() => undefined)
          return groupRow(group, ledger, decimals, myTag, unshown(group.groupId))
        }),
      )
      if (!cancelled) setRows(next)
    }
    void read()
    const unsubscribe = ledgerStore().subscribe(() => void read())
    return () => {
      cancelled = true
      unsubscribe()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join("|"), decimals, myTag, ids.filter(unshown).join("|")])

  return (
    <>
      {rows.map((g) => {
        const found = pots.get(g.groupId)
        const pot = hasStrip(found) ? found : undefined
        return (
          <Card
            key={g.groupId}
            radius={pot ? 20 : 16}
            padding={pot ? 14 : 12}
            className="ww-links__row"
            style={{
              flexDirection: "column",
              alignItems: "stretch",
              gap: 12,
              ...(pot ? { boxShadow: "inset 0 0 0 1px var(--border-hairline)" } : {}),
            }}
          >
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-links__main"
              onClick={() => navigate(groupRoute(g.groupId))}
            >
              <GroupAvatar name={g.title} size={pot ? 44 : 40} />
              <span className="ww-links__text">
                <span className="ww-links__title" style={{ fontSize: pot ? 16 : 15 }}>
                  {g.title}
                </span>
                <span className="ww-links__sub">{g.sub}</span>
              </span>
              {g.balance && (
                <span className="ww-links__title" data-tone={g.balance.tone}>
                  {g.balance.text}
                </span>
              )}
            </button>
            {pot && (
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable"
                onClick={() => navigate(pot.path)}
              >
                <GroupPotStrip pot={pot} decimals={decimals} />
              </button>
            )}
          </Card>
        )
      })}
    </>
  )
}
