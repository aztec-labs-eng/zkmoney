import { useEffect, useMemo, useState, type CSSProperties } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  decodeRequestInline,
  normalizeTag,
  serviceStatus,
  type RequestInlinePacket,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { bundledLinkLocator } from "@obsidion/sdk"
import { GradientInitialAvatar, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { formatUnits } from "viem"
import { showReportableError } from "../../../../errors/errorModal"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import { BackHeader } from "../../../../ui/BackHeader/BackHeader"
import { usdAtomic } from "../../../../ui/format"
import shared from "../../../pots/pots.module.css"
import { lockAtomic, readTable, roulettePlayers, type Seat, type Table } from "../roulette"
import { findSeatRecords, publishSeat, sendLock } from "../rouletteTable"
import copy from "../roulette.copy"
import styles from "./RouletteScreen.module.css"

/** How often an unfinished table is read again. */
const TABLE_POLL_MS = 8_000

type Step =
  | { kind: "idle" }
  | { kind: "locking" }
  | { kind: "seating"; lockTx: string }
  | { kind: "seatFailed"; lockTx: string }

/** `/roulette?roulette=<players>#<request>`: a split request's table, where a payer locks and spins. */
export function RouletteScreen({ node }: { node: AztecNode }) {
  const { hash, search } = useLocation()
  const players = roulettePlayers(search)
  const packet = useMemo(() => {
    try {
      const decoded = decodeRequestInline(hash.replace(/^#/, ""))
      const requesterTag = normalizeTag(decoded.requesterTag)
      return requesterTag && decoded.amountAtomic > 0n ? { ...decoded, requesterTag } : undefined
    } catch {
      return undefined
    }
  }, [hash])
  return (
    <div className={`ww-panel ${shared.page}`}>
      <BackHeader title={copy.title} fallback="/" />
      <div className={`ww-panel__scroll ${shared.body}`}>
        {packet && players ? (
          <RouletteTable node={node} packet={packet} players={players} />
        ) : (
          <section className={shared.card}>
            <span className={shared.hint}>{copy.badLink}</span>
          </section>
        )}
      </div>
    </div>
  )
}

function useTable(node: AztecNode, requestId: string, players: number) {
  const { contractService } = useSession()
  const contracts = useStore(contractService, serviceStatus) === "ready"
  const [table, setTable] = useState<Table>()
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  // eslint-disable-next-line local/effect-hook -- ZKM-1806
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const classes = contracts ? await contractService.ready() : bundledLinkLocator
        const next = readTable(requestId, await findSeatRecords(node, classes, requestId), players)
        if (stopped) return
        setTable(next)
        setFailed(false)
        if (next.phase === "spun") return
      } catch (e) {
        if (stopped) return
        console.warn("[roulette] table read failed:", e)
        setFailed(true)
      }
      // eslint-disable-next-line local/timer-in-view -- ZKM-1806
      timer = setTimeout(() => void read(), TABLE_POLL_MS)
    }
    void read()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [node, requestId, players, contracts, contractService, tick])
  return { table, failed, reread: () => setTick((n) => n + 1) }
}

function RouletteTable({
  node,
  packet,
  players,
}: {
  node: AztecNode
  packet: RequestInlinePacket
  players: number
}) {
  const session = useSession()
  const navigate = useNavigate()
  const me = useStore(session.identity).value?.handle
  const myTag = me ? normalizeTag(me) : null
  const own = myTag === packet.requesterTag
  const decimals = packet.tokenDecimals ?? 6
  const lock = usdAtomic(lockAtomic(packet.amountAtomic, players), decimals)
  const { table, failed, reread } = useTable(node, packet.requestId, players)
  const [step, setStep] = useState<Step>({ kind: "idle" })

  const seats = table?.seats ?? []
  const mySeat = seats.findIndex((s) => s.tag === myTag)
  const taken = seats.length

  const takeSeat = async (lockTx: string) => {
    if (!myTag) return
    setStep({ kind: "seating", lockTx })
    try {
      await publishSeat(session, packet.requestId, { tag: myTag, lockTx })
      setStep({ kind: "idle" })
      reread()
    } catch (e) {
      console.warn("[roulette] seat not published:", e)
      setStep({ kind: "seatFailed", lockTx })
    }
  }

  const play = async () => {
    if (!myTag) return
    setStep({ kind: "locking" })
    let lockTx: string
    try {
      lockTx = await sendLock(session, { packet, players, senderTag: myTag }, () => {})
    } catch (e) {
      setStep({ kind: "idle" })
      if (!isPasskeyCancelled(e)) showReportableError(e, "contact:send")
      return
    }
    await takeSeat(lockTx)
  }

  const refund = (seat: Seat) =>
    navigate(`/contacts/${encodeURIComponent(seat.tag)}/send`, {
      state: {
        request: {
          id: packet.requestId,
          tag: seat.tag,
          amount: Number(formatUnits(lockAtomic(packet.amountAtomic, players), decimals)),
          source: "link",
          note: copy.refundNote,
        },
      },
    })

  return (
    <>
      <section className={`${shared.card} ${shared.hero}`}>
        <span className={shared.eyebrow}>{fmt(copy.bill, { bill: lock })}</span>
        <span className={shared.heroAmount}>🎰</span>
        <span className={shared.heroSub}>
          {taken >= players
            ? fmt(copy.full, { players })
            : fmt(copy.seats, { taken, players, left: players - taken })}
        </span>
        <div className={shared.bar}>
          <div className={shared.barFill} style={{ width: `${(taken / players) * 100}%` }} />
        </div>
      </section>

      {table?.phase === "spun" && (
        <Spin
          table={table}
          myTag={myTag}
          own={own}
          lock={lock}
          requester={packet.requesterTag}
          refund={refund}
        />
      )}

      <section className={shared.card} data-testid="roulette-seats">
        {Array.from({ length: players }, (_, i) => {
          const seat = seats[i]
          const lost = table?.phase === "spun" && table.loser === i
          return (
            <div className={shared.row} key={i}>
              <GradientInitialAvatar name={seat?.tag ?? "?"} size={32} />
              <span className={shared.rowMain}>
                <span className={shared.rowTitle}>
                  {seat ? (seat.tag === myTag ? copy.you : `@${seat.tag}`) : copy.openSeat}
                </span>
              </span>
              {seat && (
                <span className={`${shared.rowAmount}${lost ? ` ${styles.loser}` : ""}`}>
                  {fmt(copy.locked, { lock })}
                </span>
              )}
            </div>
          )
        })}
      </section>

      {!table && !failed && <Spinner size={20} />}
      {failed && <span className={shared.hint}>{copy.readFailed}</span>}

      {table?.phase === "open" && !own && (
        <section className={shared.card}>
          {mySeat >= 0 ? (
            <span className={`${shared.rowTitle} ${styles.status}`}>
              <Spinner size={14} /> {copy.waiting}
            </span>
          ) : step.kind === "locking" || step.kind === "seating" ? (
            <span className={`${shared.rowTitle} ${styles.status}`}>
              <Spinner size={14} />{" "}
              {step.kind === "locking" ? fmt(copy.locking, { lock }) : copy.seating}
            </span>
          ) : step.kind === "seatFailed" ? (
            <>
              <span className={shared.error}>{copy.seatFailed}</span>
              <PrimaryGradientButton
                title={copy.retrySeat}
                onClick={() => void takeSeat(step.lockTx)}
              />
            </>
          ) : (
            <>
              <span className={shared.hint}>{fmt(copy.lockHint, { lock })}</span>
              <PrimaryGradientButton title={fmt(copy.lock, { lock })} onClick={() => void play()} />
            </>
          )}
          <span className={shared.hint}>{fmt(copy.prototype, { tag: packet.requesterTag })}</span>
        </section>
      )}
      {table?.phase === "open" && own && (
        <section className={shared.card}>
          <span className={`${shared.rowTitle} ${styles.status}`}>
            <Spinner size={14} /> {copy.waiting}
          </span>
        </section>
      )}
      {table?.phase === "spun" && mySeat < 0 && !own && (
        <section className={shared.card}>
          <span className={shared.hint}>{copy.tableFull}</span>
        </section>
      )}
    </>
  )
}

/** Rounds the reel turns before it stops on the loser. */
const REEL_ROUNDS = 6

function Spin({
  table,
  myTag,
  own,
  lock,
  requester,
  refund,
}: {
  table: Extract<Table, { phase: "spun" }>
  myTag: string | null
  own: boolean
  lock: string
  requester: string
  refund: (seat: Seat) => void
}) {
  const [done, setDone] = useState(false)
  const tags = table.seats.map((s) => (s.tag === myTag ? copy.you : `@${s.tag}`))
  const strip = Array.from({ length: REEL_ROUNDS }, () => tags).flat()
  strip.push(...tags.slice(0, table.loser + 1))
  const stop = { "--reel-stop": `-${(strip.length - 1) * 56}px` } as CSSProperties
  const loser = table.seats[table.loser]!
  const iLost = loser.tag === myTag
  const iPlayed = table.seats.some((s) => s.tag === myTag)

  return (
    <section className={`${shared.card} ${shared.hero}`} data-testid="roulette-spin">
      <div className={styles.reel} aria-hidden={!done}>
        <div
          className={`${styles.reelStrip} ${styles.spinning}`}
          style={stop}
          onAnimationEnd={() => setDone(true)}
        >
          {strip.map((tag, i) => (
            <span key={i} className={styles.reelItem}>
              {tag}
            </span>
          ))}
        </div>
      </div>
      {done && (
        <>
          {iPlayed && !own ? (
            <>
              <span className={`${styles.result}${iLost ? ` ${styles.loser}` : ` ${shared.good}`}`}>
                {iLost ? copy.lost : fmt(copy.won, { lock })}
              </span>
              <span className={shared.heroSub}>
                {iLost ? fmt(copy.lostSub, { lock }) : fmt(copy.wonSub, { tag: requester })}
              </span>
            </>
          ) : (
            <span className={styles.result}>{fmt(copy.loserPays, { tag: loser.tag })}</span>
          )}
          {own && (
            <div className={styles.offer}>
              <span className={shared.hint}>{copy.refunds}</span>
              {table.seats
                .filter((_, i) => i !== table.loser)
                .map((seat) => (
                  <div className={shared.row} key={seat.tag}>
                    <GradientInitialAvatar name={seat.tag} size={32} />
                    <span className={shared.rowMain}>
                      <span className={shared.rowTitle}>@{seat.tag}</span>
                    </span>
                    <button
                      type="button"
                      className={`zkm-btn-reset zkm-pressable ${shared.link}`}
                      onClick={() => refund(seat)}
                    >
                      {fmt(copy.refund, { lock })}
                    </button>
                  </div>
                ))}
            </div>
          )}
          <span className={styles.digest}>
            {fmt(copy.picked, { players: table.players, digest: table.digest.slice(0, 18) })}
          </span>
        </>
      )}
    </section>
  )
}
