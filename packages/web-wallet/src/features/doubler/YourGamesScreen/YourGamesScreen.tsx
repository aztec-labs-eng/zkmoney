/** The games this account opened: each opens its link's screen; one of an older class only says so. */
import { useNavigate } from "react-router-dom"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  bestEffort,
  doublerGameRows,
  formatDateLabel,
  NO_DOUBLER_GAMES,
  useStore,
  type DoublerGameRecord,
} from "@obsidion/front-core"
import { base64UrlToBytes, doublerLinkOfSeed, encodeDoublerInline } from "@obsidion/sdk"
import { Icon, RowChevron, SettingsRow, Spinner } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { useBack } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { PayModalChrome } from "../../../ui/PayModalChrome"
import copy from "./YourGamesScreen.copy"
import styles from "./YourGamesScreen.module.css"

const icon = (
  <span className="ww-send-option__icon">
    <Icon name="coins" size={24} color="#fff" />
  </span>
)

/** A kept game's full link fragment, derived from its seed with no chain lookup. */
async function gameFragment(record: DoublerGameRecord): Promise<string> {
  const link = await doublerLinkOfSeed(base64UrlToBytes(record.seed), {
    classId: Fr.fromString(record.classId),
    chainId: record.chainId,
    rollupVersion: record.rollupVersion,
  })
  return encodeDoublerInline(link)
}

export function YourGamesScreen() {
  const back = useBack("/send")
  const navigate = useNavigate()
  const session = useSession()
  const games = useStore(session.doublerGames?.view ?? NO_DOUBLER_GAMES)
  const operations = useStore(session.operations.view)
  const classId = useStore(session.doubler.classId())
  const open = (record: DoublerGameRecord) =>
    void bestEffort("doubler.invalidLink", gameFragment(record)).then(
      (fragment) => fragment && navigate(`/link#${fragment}`),
    )

  const body =
    classId.status === "failed" ? (
      <p className={styles.status}>{errorMessage(classId.error)}</p>
    ) : classId.status === "pending" || !games.loaded ? (
      <div className={styles.status}>
        <Spinner size={20} />
      </div>
    ) : (
      <div className={styles.list}>
        {doublerGameRows(games, operations, classId.value).map(({ record, current, opening }) => (
          <SettingsRow
            key={record.game}
            label={fmt(copy.opened, { date: formatDateLabel(record.createdAt) })}
            description={current ? (opening ? copy.opening : copy.open) : copy.older}
            disabled={!current}
            onClick={current ? () => open(record) : undefined}
            trailing={current ? <RowChevron /> : undefined}
          />
        ))}
      </div>
    )

  return (
    <Modal variant="bare" label={copy.title} className="ww-pay" onClose={back}>
      <PayModalChrome title={copy.title} subtitle={copy.subtitle} onClose={back} avatar={icon} />
      {body}
    </Modal>
  )
}
