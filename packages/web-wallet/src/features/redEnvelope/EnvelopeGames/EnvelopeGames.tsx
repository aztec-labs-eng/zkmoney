/** The Games page's red envelopes: send one, and the envelopes this account sent, each opening its link. */
import type { ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  bestEffort,
  formatDateLabel,
  NO_RED_ENVELOPES,
  redEnvelopeRows,
  type RedEnvelopeRecord,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { base64UrlToBytes, encodeRedEnvelopeInline, redEnvelopeLinkOfSeed } from "@obsidion/sdk"
import { Icon, RowChevron, SettingsRow, Spinner } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { EnvelopeIcon } from "../EnvelopeIcon/EnvelopeIcon"
import { envelopeAmount } from "../redEnvelope"
import copy from "./EnvelopeGames.copy"
import styles from "./EnvelopeGames.module.css"

/** A kept envelope's full link fragment, derived from its seed with no chain lookup. */
async function envelopeFragment(record: RedEnvelopeRecord): Promise<string> {
  const link = await redEnvelopeLinkOfSeed(base64UrlToBytes(record.seed), {
    classId: Fr.fromString(record.classId),
    chainId: record.chainId,
    rollupVersion: record.rollupVersion,
  })
  return encodeRedEnvelopeInline(link)
}

export function EnvelopeGames() {
  const navigate = useNavigate()
  const session = useSession()
  const envelopes = useStore(session.redEnvelopes?.view ?? NO_RED_ENVELOPES)
  const operations = useStore(session.operations.view)
  const classId = useStore(session.redEnvelope.classId())
  const open = (record: RedEnvelopeRecord) =>
    void bestEffort("redEnvelope.invalidLink", envelopeFragment(record)).then(
      (fragment) => fragment && navigate(`/link#${fragment}`),
    )

  const rows =
    classId.status === "ready" ? redEnvelopeRows(envelopes, operations, classId.value) : []
  let yours: ReactNode
  if (classId.status === "failed")
    yours = <p className={styles.status}>{errorMessage(classId.error)}</p>
  else if (classId.status === "pending" || !envelopes.loaded)
    yours = (
      <div className={styles.status}>
        <Spinner size={20} />
      </div>
    )
  else if (rows.length === 0)
    yours = (
      <p className={styles.status} data-testid="envelopes-empty">
        {copy.empty}
      </p>
    )
  else
    yours = rows.map(({ record, current, opening }) => (
      <SettingsRow
        key={record.envelope}
        label={fmt(copy.row, {
          total: envelopeAmount(BigInt(record.total)),
          shares: String(record.shares),
        })}
        description={
          current
            ? opening
              ? copy.sending
              : fmt(copy.sent, { date: formatDateLabel(record.createdAt) })
            : copy.older
        }
        disabled={!current}
        onClick={current ? () => open(record) : undefined}
        trailing={current ? <RowChevron /> : undefined}
      />
    ))

  return (
    <>
      <button
        type="button"
        className="zkm-btn-reset ww-send-option"
        onClick={() => navigate("/envelope/new")}
        data-testid="envelopes-start"
      >
        <span className={styles.optionBody}>
          <EnvelopeIcon size={40} />
          <span className="ww-send-option__text">
            <span>{copy.start}</span>
            <span>{copy.startLine}</span>
          </span>
        </span>
        <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
      </button>
      <section className={styles.section} data-testid="envelopes-yours">
        <span className="ww-contacts__label">{copy.yours}</span>
        {yours}
      </section>
    </>
  )
}
