import { useMemo } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { WalletError } from "@obsidion/front-core"
import { GradientInitialAvatar, PrimaryGradientButton } from "@obsidion/web-ds"
import { showReportableError } from "../../../errors/errorModal"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { ActivityListSkeleton } from "../../../ui/Skeletons"
import { PotHeader } from "../PotHeader/PotHeader"
import { PotJoinCard } from "../PotJoinCard/PotJoinCard"
import { joinPot, saveInvite } from "../potFlows"
import { inviteOf, potDate, potPath } from "../potView"
import { usePot } from "../usePot"
import shared from "../pots.module.css"
import copy from "./JoinPotScreen.copy"
import styles from "./JoinPotScreen.module.css"

/** Where an invite link lands: the pot it opens, and a seat in it for a buy-in. */
export function JoinPotScreen() {
  const session = useSession()
  const navigate = useNavigate()
  const { hash } = useLocation()
  const invite = useMemo(() => inviteOf(hash), [hash])
  const key = useMemo(
    () => invite && { secret: invite.potSecret.toString(), classId: invite.classId.toString() },
    [invite],
  )
  const { read, summary } = usePot(key)

  const save = async () => {
    if (!invite) throw new WalletError("invariant", "no invite")
    const record = await saveInvite(session, invite)
    navigate(potPath(record.address), { replace: true })
    return record
  }
  const join = async (amount: bigint) => {
    const record = await save()
    return joinPot(session, record, amount)
  }

  return (
    <div className={`ww-panel ${shared.page}`}>
      <PotHeader
        title={invite ? fmt(copy.title, { name: invite.name }) : copy.fallbackTitle}
        fallback="/pots"
      />
      <div className={`ww-panel__scroll ${shared.body}`}>
        {!invite && (
          <section className={shared.card}>
            <span className={shared.hint}>{copy.badLink}</span>
          </section>
        )}
        {invite && read.status === "pending" && <ActivityListSkeleton rows={2} />}
        {invite && read.status === "failed" && (
          <section className={shared.card}>
            <span className={shared.hint}>{copy.notOpen}</span>
          </section>
        )}
        {invite && read.status === "ready" && summary && (
          <>
            <section className={`${shared.card} ${shared.hero}`}>
              <GradientInitialAvatar name={invite.name} size={56} />
              <span className={styles.name}>{fmt(copy.invited, { name: invite.name })}</span>
              <span className={shared.heroSub}>
                {fmt(copy.rules, {
                  threshold: read.value.config.threshold,
                  members: read.value.config.maxMembers,
                  date: potDate(read.value.config.expiresAt),
                })}
              </span>
              <span className={shared.heroSub}>
                {fmt(copy.joined, {
                  joined: read.value.members.length,
                  members: read.value.config.maxMembers,
                })}
              </span>
            </section>
            {summary.me ? (
              <section className={shared.card}>
                <span className={shared.hint}>{copy.member}</span>
                <PrimaryGradientButton
                  title={copy.open}
                  onClick={() =>
                    void save().catch((e: unknown) => showReportableError(e, "pot:open"))
                  }
                />
              </section>
            ) : summary.phase === "open" ? (
              <PotJoinCard state={read.value} join={join} />
            ) : (
              <section className={shared.card}>
                <span className={shared.hint}>{copy.ended}</span>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  )
}
