import { useNavigate, useParams } from "react-router-dom"
import { useStore, type PotSummary } from "@obsidion/front-core"
import type { PotState } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { usdAtomic } from "../../../ui/format"
import { ActivityListSkeleton } from "../../../ui/Skeletons"
import { PotActions } from "../PotActions/PotActions"
import { PotEnded } from "../PotEnded/PotEnded"
import { BackHeader } from "../../../ui/BackHeader/BackHeader"
import { PotMembers } from "../PotMembers/PotMembers"
import { PotProposals } from "../PotProposals/PotProposals"
import { potDate } from "../potView"
import { useDecimals, usePot, usePotList, usePotRecord } from "../usePot"
import shared from "../pots.module.css"
import copy from "./PotScreen.copy"
import styles from "./PotScreen.module.css"

function Hero({ state, summary }: { state: PotState; summary: PotSummary }) {
  const decimals = useDecimals()
  const { threshold, maxMembers, expiresAt } = state.config
  const joined = state.members.length
  return (
    <section className={`${shared.card} ${shared.hero}`} data-testid="pot-hero">
      <span className={shared.eyebrow}>{copy.inPot}</span>
      <span className={shared.heroAmount}>{usdAtomic(summary.balance, decimals)}</span>
      <span className={shared.heroSub}>
        {fmt(copy.rules, { threshold, members: maxMembers, date: potDate(expiresAt) })}
      </span>
      <div className={shared.bar}>
        <div className={shared.barFill} style={{ width: `${(joined / maxMembers) * 100}%` }} />
      </div>
      <span className={shared.heroSub}>{fmt(copy.joined, { joined, members: maxMembers })}</span>
    </section>
  )
}

/** One pot: what it holds, what its members can do with it, and who is in it. */
export function PotScreen() {
  const session = useSession()
  const navigate = useNavigate()
  const { address } = useParams()
  const record = usePotRecord(address)
  const { loaded } = usePotList()
  const { read, summary, me } = usePot(record)
  const now = useStore(session.page.wallClock)
  const removable = summary && summary.phase !== "open" && !summary.refund

  const remove = async () => {
    if (!record || !session.pots) return
    await session.pots.apply(record.address, { type: "hidden", at: now })
    navigate("/pots", { replace: true })
  }

  return (
    <div className={`ww-panel ${shared.page}`}>
      <BackHeader title={record?.name ?? copy.title} fallback="/pots" />
      <div className={`ww-panel__scroll ${shared.body}`}>
        {!record && loaded && (
          <section className={shared.card}>
            <span className={shared.hint}>{copy.missing}</span>
          </section>
        )}
        {record && read.status === "pending" && <ActivityListSkeleton rows={3} />}
        {record && read.status === "failed" && (
          <section className={shared.card}>
            <span className={shared.hint}>{copy.notOpen}</span>
          </section>
        )}
        {record && read.status === "ready" && summary && me && (
          <>
            <Hero state={read.value} summary={summary} />
            {summary.phase === "open" ? (
              <PotActions record={record} state={read.value} summary={summary} me={me} />
            ) : (
              <PotEnded record={record} state={read.value} summary={summary} />
            )}
            <PotProposals record={record} state={read.value} summary={summary} me={me} />
            <PotMembers record={record} state={read.value} me={me} />
            {removable && (
              <button
                type="button"
                className={`zkm-btn-reset zkm-pressable ${styles.remove}`}
                onClick={() => void remove()}
              >
                {copy.remove}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
