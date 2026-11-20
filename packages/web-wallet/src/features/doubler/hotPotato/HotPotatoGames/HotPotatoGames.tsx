/** Hot potato in the Games tab: its start row, and the games this account opened, each opening its link. */
import { useNavigate } from "react-router-dom"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  bestEffort,
  formatDateLabel,
  hotPotatoGameRows,
  NO_DOUBLER_GAMES,
  type HotPotatoGameRecord,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { base64UrlToBytes, encodeHotPotatoInline, hotPotatoLinkOfSeed } from "@obsidion/sdk"
import { Icon, RowChevron, SettingsRow } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import styles from "../../GamesScreen/GamesScreen.module.css"
import { PotatoIcon } from "../PotatoIcon/PotatoIcon"
import copy from "./HotPotatoGames.copy"

/** A kept game's full link fragment, derived from its seed with no chain lookup. */
async function gameFragment(record: HotPotatoGameRecord): Promise<string> {
  const link = await hotPotatoLinkOfSeed(base64UrlToBytes(record.seed), {
    classId: Fr.fromString(record.classId),
    chainId: record.chainId,
    rollupVersion: record.rollupVersion,
  })
  return encodeHotPotatoInline(link)
}

export function HotPotatoGames() {
  const navigate = useNavigate()
  const session = useSession()
  const games = useStore(session.hotPotatoGames?.view ?? NO_DOUBLER_GAMES)
  const operations = useStore(session.operations.view)
  const classId = useStore(session.hotPotato.classId())
  const open = (record: HotPotatoGameRecord) =>
    void bestEffort("hotPotato.invalidLink", gameFragment(record)).then(
      (fragment) => fragment && navigate(`/link#${fragment}`),
    )
  const rows = classId.status === "ready" ? hotPotatoGameRows(games, operations, classId.value) : []

  return (
    <>
      <button
        type="button"
        className="zkm-btn-reset ww-send-option"
        onClick={() => navigate("/hot-potato/new")}
        data-testid="games-start-hot-potato"
      >
        <span className={styles.optionBody}>
          <span className="ww-send-option__icon">
            <PotatoIcon size={28} />
          </span>
          <span className="ww-send-option__text">
            <span>{copy.start}</span>
            <span>{copy.startLine}</span>
          </span>
        </span>
        <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
      </button>
      {rows.length > 0 && (
        <section className={styles.section} data-testid="games-hot-potatoes">
          <span className="ww-contacts__label">{copy.yours}</span>
          {rows.map(({ record, current, opening }) => (
            <SettingsRow
              key={record.game}
              label={fmt(copy.opened, { date: formatDateLabel(record.createdAt) })}
              description={current ? (opening ? copy.opening : copy.open) : copy.older}
              disabled={!current}
              onClick={current ? () => open(record) : undefined}
              trailing={current ? <RowChevron /> : undefined}
            />
          ))}
        </section>
      )}
    </>
  )
}
