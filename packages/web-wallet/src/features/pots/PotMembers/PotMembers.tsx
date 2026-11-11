import type { PotRecord, PotUnsettled } from "@obsidion/front-core"
import type { PotMember, PotState } from "@obsidion/sdk"
import { GradientInitialAvatar } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { usdAtomic } from "../../../ui/format"
import { useLinkSharing } from "../../../ui/hooks"
import { PotConfirming } from "../PotConfirming/PotConfirming"
import { potInviteUrl } from "../potView"
import { useDecimals } from "../usePot"
import { usePotName } from "../usePotName"
import shared from "../pots.module.css"
import copy from "./PotMembers.copy"
import styles from "./PotMembers.module.css"

function MemberRow({
  member,
  me,
  confirming,
}: {
  member: PotMember
  me?: string
  /** A transaction of this page changes the member's seat or shares. */
  confirming: boolean
}) {
  const decimals = useDecimals()
  const account = member.account.toString()
  const name = usePotName(account, me, member.tag)
  return (
    <div className={shared.row}>
      <GradientInitialAvatar name={member.tag ?? account} size={32} />
      <span className={shared.rowMain}>
        <span className={shared.rowTitle}>{name}</span>
        {confirming && <PotConfirming />}
      </span>
      <span className={shared.rowAmount}>
        {member.shares > 0n
          ? fmt(copy.added, { amount: usdAtomic(member.shares, decimals) })
          : copy.refunded}
      </span>
    </div>
  )
}

function InviteRow({
  record,
  invite,
  n,
  joined,
  locked,
}: {
  record: PotRecord
  invite: string
  n: number
  joined: boolean
  /** The pot's open has not landed, so the link cannot go out yet. */
  locked: boolean
}) {
  const url = potInviteUrl(window.location.origin, record, invite)
  const {
    copied,
    copy: copyLink,
    share,
  } = useLinkSharing(
    url,
    fmt(copy.shareTitle, { name: record.name }),
    fmt(copy.shareText, { name: record.name }),
  )
  return (
    <div className={shared.row} data-testid="pot-invite">
      <span className={shared.rowMain}>
        <span className={shared.rowTitle}>{fmt(copy.invite, { n })}</span>
        <span className={`${shared.rowSub}${joined ? ` ${shared.good}` : ""}`}>
          {joined ? copy.joined : copy.open}
        </span>
      </span>
      {!joined && !locked && (
        <span className={styles.actions}>
          <button
            type="button"
            className={`zkm-btn-reset zkm-pressable ${shared.link}`}
            onClick={() => void copyLink()}
            data-testid="pot-invite-copy"
          >
            {copied ? copy.copied : copy.copy}
          </button>
          <button
            type="button"
            className={`zkm-btn-reset zkm-pressable ${shared.link}`}
            onClick={() => void share()}
          >
            {copy.share}
          </button>
        </span>
      )}
    </div>
  )
}

/** Who is in the pot and what each put in; the creator also holds the others' invite links. */
export function PotMembers({
  record,
  state,
  unsettled,
  me,
}: {
  record: PotRecord
  state: PotState
  unsettled: PotUnsettled
  me?: string
}) {
  const claimed = new Set(state.members.map((m) => m.invitee.toString()))
  const waiting = state.config.maxMembers - state.members.length
  // The creator opened the pot with its own invite first, then `invites` in order.
  const others = record.invites ?? []
  return (
    <>
      <section className={shared.card}>
        <span className={shared.eyebrow}>
          {fmt(copy.title, { joined: state.members.length, members: state.config.maxMembers })}
        </span>
        {state.members.map((member) => (
          <MemberRow
            key={member.invitee.toString()}
            member={member}
            me={me}
            confirming={unsettled.members.includes(member.account.toString().toLowerCase())}
          />
        ))}
        {waiting > 0 && !others.length && (
          <span className={shared.hint}>{fmt(copy.waiting, { count: waiting })}</span>
        )}
      </section>
      {others.length > 0 && (
        <section className={shared.card}>
          <span className={shared.eyebrow}>{copy.invites}</span>
          {others.map((invite, i) => (
            <InviteRow
              key={invite}
              record={record}
              invite={invite}
              n={i + 2}
              joined={claimed.has(state.invitees[i + 1]?.toString() ?? "")}
              locked={unsettled.opening}
            />
          ))}
          <span className={shared.hint}>
            {unsettled.opening ? copy.invitesLocked : copy.invitesHint}
          </span>
        </section>
      )}
    </>
  )
}
