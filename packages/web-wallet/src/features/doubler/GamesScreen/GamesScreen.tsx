/** Games: one list of every game to start, then one list of every game this account opened, newest first. */
import type { ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  bestEffort,
  doublerGameRows,
  formatDateLabel,
  longShotGameRows,
  NO_DOUBLER_GAMES,
  NO_LONG_SHOT_GAMES,
  type DoublerGameRecord,
  type LongShotGameRecord,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  base64UrlToBytes,
  doublerLinkOfSeed,
  encodeDoublerInline,
  encodeLongShotInline,
  longShotLinkOfSeed,
} from "@obsidion/sdk"
import { GradientText, Icon, RowChevron, SettingsRow, Spinner } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import sides from "../doubler.copy"
import { EnvelopeStart, useEnvelopeRows } from "../../redEnvelope/EnvelopeGames/EnvelopeGames"
import { HotPotatoStart, useHotPotatoRows } from "../hotPotato/HotPotatoGames/HotPotatoGames"
import copy from "./GamesScreen.copy"
import styles from "./GamesScreen.module.css"

/** A kept game's full link fragment, derived from its seed with no chain lookup. */
async function gameFragment(record: DoublerGameRecord): Promise<string> {
  const link = await doublerLinkOfSeed(base64UrlToBytes(record.seed), {
    classId: Fr.fromString(record.classId),
    chainId: record.chainId,
    rollupVersion: record.rollupVersion,
  })
  return encodeDoublerInline(link)
}

/** A kept Long shot game's full link fragment, derived from its seed with no chain lookup. */
async function longShotFragment(record: LongShotGameRecord): Promise<string> {
  const link = await longShotLinkOfSeed(base64UrlToBytes(record.seed), {
    classId: Fr.fromString(record.classId),
    chainId: record.chainId,
    rollupVersion: record.rollupVersion,
  })
  return encodeLongShotInline(link)
}

/** A row of the list of games this account opened: what it says, and what opening it does. */
interface GameRow {
  key: string
  createdAt: number
  label: string
  description: ReactNode
  current: boolean
  onOpen: () => void
}

/** A game's rows in the list, with whether they are still loading or failed to. */
export interface GameSource {
  rows: GameRow[]
  pending: boolean
  error?: unknown
}

/**
 * `moreStarts` and `moreRows`: the start rows and opened games of the games ranked above Doubler, which this screen
 * cannot import.
 */
export function GamesScreen({
  moreStarts,
  moreRows = [],
}: {
  moreStarts?: ReactNode
  moreRows?: GameSource[]
}) {
  const navigate = useNavigate()
  const session = useSession()
  const games = useStore(session.doublerGames?.view ?? NO_DOUBLER_GAMES)
  const operations = useStore(session.operations.view)
  const classic = useStore(session.doubler.classId("classic"))
  const pot = useStore(session.doubler.classId("pot"))
  const longShots = useStore(session.longShotGames?.view ?? NO_LONG_SHOT_GAMES)
  const longShotClass = useStore(session.longShot.classId())
  const envelopes = useEnvelopeRows()
  const hotPotatoes = useHotPotatoRows()
  const visit = (fragment: string | undefined) => fragment && navigate(`/link#${fragment}`)
  const open = (record: DoublerGameRecord) =>
    void bestEffort("doubler.invalidLink", gameFragment(record)).then(visit)
  const openLongShot = (record: LongShotGameRecord) =>
    void bestEffort("longShot.invalidLink", longShotFragment(record)).then(visit)

  const doublerRows =
    classic.status === "ready" && pot.status === "ready"
      ? doublerGameRows(games, operations, { classic: classic.value, pot: pot.value }).map(
          ({ record, variant, opening }) => {
            const date = formatDateLabel(record.createdAt)
            return {
              key: record.game,
              createdAt: record.createdAt,
              label: variant
                ? fmt(copy.named, { name: sides.names[variant], date })
                : fmt(copy.opened, { date }),
              description: variant ? (opening ? copy.opening : copy.open) : copy.older,
              current: variant !== undefined,
              onOpen: () => open(record),
            }
          },
        )
      : []

  const longShotRows =
    longShotClass.status === "ready"
      ? longShotGameRows(longShots, operations, longShotClass.value).map(
          ({ record, current, opening }) => ({
            key: record.game,
            createdAt: record.createdAt,
            label: fmt(copy.longShotOpened, { date: formatDateLabel(record.createdAt) }),
            description: current ? (opening ? copy.opening : copy.open) : copy.older,
            current,
            onOpen: () => openLongShot(record),
          }),
        )
      : []

  const others: GameSource[] = [envelopes, hotPotatoes, ...moreRows]
  const rows: GameRow[] = [...doublerRows, ...longShotRows, ...others.flatMap((o) => o.rows)].sort(
    (a, b) => b.createdAt - a.createdAt,
  )
  const failed = [classic, pot, longShotClass].find((c) => c.status === "failed")
  const error = failed?.status === "failed" ? failed.error : others.find((o) => o.error)?.error
  const pending =
    classic.status === "pending" ||
    pot.status === "pending" ||
    longShotClass.status === "pending" ||
    !games.loaded ||
    !longShots.loaded ||
    others.some((o) => o.pending)
  let yours: ReactNode
  if (error) yours = <p className={styles.status}>{errorMessage(error)}</p>
  else if (rows.length === 0 && pending)
    yours = (
      <div className={styles.status}>
        <Spinner size={20} />
      </div>
    )
  else if (rows.length === 0)
    yours = (
      <p className={styles.status} data-testid="games-empty">
        {copy.empty}
      </p>
    )
  else
    yours = rows.map(({ key, label, description, current, onOpen }) => (
      <SettingsRow
        key={key}
        label={label}
        description={description}
        disabled={!current}
        onClick={current ? onOpen : undefined}
        trailing={current ? <RowChevron /> : undefined}
      />
    ))

  return (
    <div className={`ww-panel ${styles.panel}`}>
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
        <section className={styles.starts} data-testid="games-starts">
          <button
            type="button"
            className="zkm-btn-reset ww-send-option"
            onClick={() => navigate("/doubler/new")}
            data-testid="games-start"
          >
            <span className={styles.optionBody}>
              <span className="ww-send-option__icon">
                <Icon name="coins" size={24} color="#fff" />
              </span>
              <span className="ww-send-option__text">
                <span>{copy.start}</span>
                <span>{copy.startLine}</span>
              </span>
            </span>
            <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
          </button>
          <button
            type="button"
            className="zkm-btn-reset ww-send-option"
            onClick={() => navigate("/long-shot/new")}
            data-testid="games-start-long-shot"
          >
            <span className={styles.optionBody}>
              <span className="ww-send-option__icon">
                <Icon name="diamond" size={24} color="#fff" />
              </span>
              <span className="ww-send-option__text">
                <span>{copy.longShot}</span>
                <span>{copy.longShotLine}</span>
              </span>
            </span>
            <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
          </button>
          <EnvelopeStart />
          <HotPotatoStart />
          {moreStarts}
        </section>
        <section className={styles.section} data-testid="games-yours">
          <span className="ww-contacts__label">{copy.yours}</span>
          {yours}
        </section>
      </div>
    </div>
  )
}
