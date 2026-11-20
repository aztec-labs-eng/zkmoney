/** Games: start one of either kind, and the games this account opened, each opening its link. */
import type { ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  bestEffort,
  doublerGameRows,
  formatDateLabel,
  NO_DOUBLER_GAMES,
  type DoublerGameRecord,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { base64UrlToBytes, doublerLinkOfSeed, encodeDoublerInline } from "@obsidion/sdk"
import { GradientText, Icon, RowChevron, SettingsRow, Spinner } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import sides from "../doubler.copy"
import { EnvelopeGames } from "../../redEnvelope/EnvelopeGames/EnvelopeGames"
import { HotPotatoGames } from "../hotPotato/HotPotatoGames/HotPotatoGames"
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

/** `children`: the other games' rows, below Doubler's. */
export function GamesScreen({ children }: { children?: ReactNode }) {
  const navigate = useNavigate()
  const session = useSession()
  const games = useStore(session.doublerGames?.view ?? NO_DOUBLER_GAMES)
  const operations = useStore(session.operations.view)
  const classic = useStore(session.doubler.classId("classic"))
  const pot = useStore(session.doubler.classId("pot"))
  const failed = classic.status === "failed" ? classic : pot.status === "failed" ? pot : undefined
  const open = (record: DoublerGameRecord) =>
    void bestEffort("doubler.invalidLink", gameFragment(record)).then(
      (fragment) => fragment && navigate(`/link#${fragment}`),
    )

  const rows =
    classic.status === "ready" && pot.status === "ready"
      ? doublerGameRows(games, operations, { classic: classic.value, pot: pot.value })
      : []
  let yours: ReactNode
  if (failed) yours = <p className={styles.status}>{errorMessage(failed.error)}</p>
  else if (classic.status === "pending" || pot.status === "pending" || !games.loaded)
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
    yours = rows.map(({ record, variant, opening }) => {
      const date = formatDateLabel(record.createdAt)
      return (
        <SettingsRow
          key={record.game}
          label={
            variant
              ? fmt(copy.named, { name: sides.names[variant], date })
              : fmt(copy.opened, { date })
          }
          description={variant ? (opening ? copy.opening : copy.open) : copy.older}
          disabled={!variant}
          onClick={variant ? () => open(record) : undefined}
          trailing={variant ? <RowChevron /> : undefined}
        />
      )
    })

  return (
    <div className={`ww-panel ${styles.panel}`}>
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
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
        <section className={styles.section} data-testid="games-yours">
          <span className="ww-contacts__label">{copy.yours}</span>
          {yours}
        </section>
        <EnvelopeGames />
        <HotPotatoGames />
        {children}
      </div>
    </div>
  )
}
