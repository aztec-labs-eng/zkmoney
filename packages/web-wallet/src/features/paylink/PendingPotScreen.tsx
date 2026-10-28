import { useEffect, useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { GroupLedgerStore, money, type PaymentRequest } from "@obsidion/front-core"
import { Card, GradientInitialAvatar, PrimaryGradientButton } from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { acceptRequestById } from "../contacts/requestActions"
import { plural } from "../group/balanceRows"
import { GroupAvatar, GroupPage } from "../group/GroupListRows"
import { manifestFromUrl } from "../group/groupManifest"
import { potTitle, ProgressBar, useGroupPots } from "../group/groupPot"
import { groupNoun } from "../group/groupSetup"
import { normalizeTag } from "../group/groupStore"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useBack } from "../../ui/hooks"
import { potDateLabel } from "./NewPotForm"
import { splitModeInviteLine } from "./potDraft"
import {
  pendingPotRows,
  pendingPotSubtitle,
  pendingPotTitle,
  type PendingPotRow,
} from "./pendingPots"
import { session } from "../../platform/session"
import { decodeSplitFragment } from "./splitLink"

/**
 * `/pots/invite#<requestId>`: an invitation this wallet has not answered. Everything shown comes
 * off the invite that arrived in chat and what the group has already shared, so Join is the same
 * tx-free accept signal the chat bubble sends; Decline lives only in the chat. A pot's row disappears from Groups the moment the
 * creator's link arrives; a group's the moment it is joined, because a group needs nothing created.
 */
// Report contexts stay literal here: zkmoney-api exports only a static vocabulary.
const REPORT_CONTEXT = { join: "paylink:pot-join" } as const

function potDate(fragment: string): number | undefined {
  try {
    return decodeSplitFragment(fragment).potDate
  } catch {
    return undefined
  }
}

/** Overlapping member avatars, the viewer first. */
function AvatarStack({ tags }: { tags: string[] }) {
  return (
    <div style={{ display: "flex" }}>
      {tags.map((tag, i) => (
        <GradientInitialAvatar
          key={tag}
          name={tag}
          size={28}
          style={{ marginLeft: i ? -8 : 0, boxShadow: "0 0 0 2px var(--surface-dark)" }}
        />
      ))}
    </div>
  )
}

export function PendingPotScreen() {
  const navigate = useNavigate()
  const back = useBack("/pots")
  const requestId = useLocation().hash.replace(/^#/, "")
  const [rows, setRows] = useState<PaymentRequest[]>([])
  const [busy, setBusy] = useState(false)
  const [costs, setCosts] = useState(0)
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const myTag = normalizeTag(loadWalletIdentity()?.handle ?? "")

  useEffect(() => {
    const read = () =>
      void session().requests.all().then((rows) => [...rows])
        .then(setRows)
        .catch(() => setRows([]))
    read()
    return session().requests.view.subscribe(read)
  }, [])

  const pending = useMemo<PendingPotRow | undefined>(
    () => pendingPotRows(rows).find((r) => r.requestId === requestId),
    [rows, requestId],
  )
  const groupId = pending?.kind === "group" ? pending.draftId : undefined
  const pot = useGroupPots(groupId ? [groupId] : []).get(groupId ?? "")
  const openPot = pot && !pot.ended ? pot : undefined

  useEffect(() => {
    if (!groupId) return
    void GroupLedgerStore.get(webStorage)
      .list(groupId)
      .then((ledger) => setCosts(ledger.expenses.length))
      .catch(() => setCosts(0))
  }, [groupId])

  // The invite carries the roster as it stood when it was sent.
  const link = rows.find((r) => r.id === requestId)?.link
  const roster = (link ? manifestFromUrl(link)?.members ?? [] : []).map((m) => m.tag)
  const tags = roster.includes(myTag) ? [myTag, ...roster.filter((t) => t !== myTag)] : roster

  const run = async (kind: keyof typeof REPORT_CONTEXT, fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      showReportableError(e, REPORT_CONTEXT[kind])
    } finally {
      setBusy(false)
    }
  }

  if (!getConfig().splitLinksEnabled || !pending) {
    return (
      <GroupPage title="Invite" onBack={back}>
        <span className="ww-pot-hint">
          {getConfig().splitLinksEnabled
            ? "This invite is no longer open."
            : "Pots and groups aren't enabled in this build."}
        </span>
        <div style={{ flex: 1 }} />
        <PrimaryGradientButton
          title="Done"
          buttonStyle="dark"
          onClick={() => navigate("/pots", { replace: true })}
        />
      </GroupPage>
    )
  }

  const title = pendingPotTitle(pending)
  const creator = `@${pending.creatorTag}`
  const sub =
    pending.state === "joined"
      ? pendingPotSubtitle(pending)
      : pending.kind === "group"
      ? costs > 0
        ? `A shared tab for the ${groupNoun(title)} · ${plural(costs, "cost")} so far`
        : `A shared tab for the ${groupNoun(title)}. No money moves until you settle up.`
      : splitModeInviteLine(pending.mode, creator)
  const date = openPot ? potDate(openPot.fragment) : undefined

  return (
    <GroupPage title="" onBack={back}>
      <div className="ww-pot-hero" style={{ alignItems: "center", gap: 10, padding: 0 }}>
        <GroupAvatar name={title} size={72} />
        <span className="ww-pot-hint" style={{ fontSize: 14 }}>
          {creator} invited you to
        </span>
        <span className="ww-pot-hero__amount" style={{ fontSize: 28 }}>
          {title}
        </span>
        {tags.length > 0 && <AvatarStack tags={tags} />}
        <span className="ww-pot-hint" style={{ fontSize: 13 }}>
          {sub}
        </span>
      </div>

      {openPot && (
        <Card
          radius={20}
          padding={14}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 10,
            boxShadow: "inset 0 0 0 1px var(--border-hairline)",
          }}
        >
          <div className="ww-pot-row" style={{ minHeight: 0 }}>
            <b style={{ fontSize: 15 }}>{potTitle(openPot.name)}</b>
            <span className="ww-pot-hint" style={{ fontSize: 13 }}>
              {money(openPot.raised, decimals)}
              {openPot.goal ? ` of ${money(openPot.goal, decimals)}` : ""}
              {date ? ` by ${potDateLabel(date)}` : ""}
            </span>
          </div>
          {openPot.goal && <ProgressBar percent={Number((openPot.raised * 100n) / openPot.goal)} />}
          {date && (
            <span className="ww-pot-hint">Miss it and the group decides what happens next.</span>
          )}
        </Card>
      )}

      <div style={{ flex: 1 }} />
      {pending.state === "invited" ? (
        <>
          <PrimaryGradientButton
            title={busy ? "Joining…" : "Join with zk.money"}
            isDisabled={busy}
            onClick={() => void run("join", () => acceptRequestById(pending.requestId))}
          />
          {openPot && (
            <PrimaryGradientButton
              title="Add to the pot from any wallet"
              buttonStyle="dark"
              onClick={() => navigate(openPot.path, { state: { potScreen: "add" } })}
            />
          )}
          {(openPot || pending.kind === "pot") && (
            <span className="ww-pot-hint" style={{ textAlign: "center" }}>
              {openPot
                ? "Adding money gives you a one-time address. You can join later."
                : `It starts once ${creator} creates it. Nothing moves until then.`}
            </span>
          )}
        </>
      ) : (
        <PrimaryGradientButton
          title="Done"
          buttonStyle="dark"
          onClick={() => navigate("/pots", { replace: true })}
        />
      )}
    </GroupPage>
  )
}
