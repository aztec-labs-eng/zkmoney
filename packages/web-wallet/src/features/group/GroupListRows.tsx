import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { GroupLedgerStore } from "@obsidion/front-core"
import { IconCircle } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { GroupPotStrip, useGroupPots } from "./groupPot"
import { groupRow, type GroupRow } from "./groupRows"
import { groupRoute } from "./groupManifest"
import { normalizeTag, type GroupRecord } from "./groupStore"

const ledgerStore = () => GroupLedgerStore.get(webStorage)

/** The Groups list rows: each group's own position, and the strip of a pot started inside it. */
export function GroupListRows({ groups }: { groups: GroupRecord[] }) {
  const navigate = useNavigate()
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const myTag = normalizeTag(loadWalletIdentity()?.handle ?? "")
  const ids = groups.map((g) => g.groupId)
  const pots = useGroupPots(ids)
  const [rows, setRows] = useState<GroupRow[]>(() =>
    groups.map((g) => groupRow(g, undefined, decimals, myTag, pots.has(g.groupId))),
  )

  useEffect(() => {
    let cancelled = false
    const read = async () => {
      const next = await Promise.all(
        groups.map(async (group) => {
          const ledger = await ledgerStore()
            .list(group.groupId)
            .catch(() => undefined)
          return groupRow(group, ledger, decimals, myTag, pots.has(group.groupId))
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
  }, [ids.join("|"), decimals, myTag, pots.size])

  return (
    <>
      {rows.map((g) => {
        const pot = pots.get(g.groupId)
        return (
          <div key={g.groupId} className="ww-links__row" style={{ flexWrap: "wrap" }}>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-links__main"
              onClick={() => navigate(groupRoute(g.groupId))}
            >
              <IconCircle name="person" />
              <span className="ww-links__text">
                <span className="ww-links__title">{g.title}</span>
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
                className="zkm-btn-reset zkm-pressable ww-links__main"
                style={{ flexBasis: "100%" }}
                onClick={() => navigate(pot.path)}
              >
                <GroupPotStrip pot={pot} decimals={decimals} />
              </button>
            )}
          </div>
        )
      })}
    </>
  )
}
