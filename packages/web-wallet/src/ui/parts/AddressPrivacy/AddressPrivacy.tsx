import { Icon, Spinner } from "@obsidion/web-ds"
import type { KnownDestination } from "@obsidion/wallet-features/withdraw/knownDestinations"
import copy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import privacyCopy from "@obsidion/wallet-features/PrivacyBadge.copy"
import type { PrivacyRing } from "@obsidion/wallet-features/privacyRing"
import type { WalletPrivacy } from "@obsidion/wallet-features/walletPrivacy"
import loopRightIcon from "../../../assets/deposit/loop-right-line.svg"
import { fmt } from "../../../lib/fmt"
import { PrivacyRingIcon } from "../PrivacyBadge/PrivacyBadge"
import { ScreeningBlockedReport, type ScreeningVerdict } from "../screening"
import styles from "./AddressPrivacy.module.css"

const SEGMENTS = ["activity", "linked", "identity"] as const

/** One phrase per segment that answered, as a sentence. */
function privacySummary(ring: PrivacyRing): string | undefined {
  const [first, second, third] = SEGMENTS.filter((s) => ring[s] !== "unknown").map((s, i) => {
    const pair = i === 0 ? copy.privacy.lead[s] : copy.privacy[s]
    return ring[s] === "clear" ? pair.clear : pair.weak
  })
  const { summary } = copy.privacy
  if (third !== undefined) return fmt(summary.three, { first: first!, second: second!, third })
  if (second !== undefined) return fmt(summary.two, { first: first!, second })
  return first !== undefined ? fmt(summary.one, { first }) : undefined
}

const CLEAR: PrivacyRing = { linked: "clear", activity: "clear", identity: "clear" }

/**
 * What the reads say about a withdrawal's address: its privacy rating, or the known destination,
 * the refusal or the failed read that stands in for one.
 */
export function AddressPrivacy({
  reading,
  blocked,
  failed,
  known,
  privacy,
  explorer,
  onRetry,
}: {
  reading: boolean
  /** The screening's refusal, where this card is what shows it. */
  blocked?: ScreeningVerdict
  failed: boolean
  known?: KnownDestination
  privacy?: WalletPrivacy
  explorer?: string
  onRetry: () => void
}) {
  const checking = reading || (!blocked && !failed && !known && !privacy)
  const answered = !checking && !blocked && !failed
  const knownCopy = answered && known ? copy.address.known[known] : undefined
  const rated = answered && !known ? privacy : undefined
  const summary = rated && privacySummary(rated.ring)
  return (
    <div
      className={styles.privacy}
      data-level={
        checking
          ? undefined
          : blocked
          ? "blocked"
          : failed
          ? "error"
          : known
          ? "High"
          : privacy?.level
      }
    >
      <span className={styles.head}>
        <span className={styles.icon}>
          {checking ? (
            <Spinner size={16} />
          ) : blocked || failed ? (
            <Icon name="alert-triangle" size={18} color="currentColor" />
          ) : (
            <PrivacyRingIcon ring={rated?.ring ?? CLEAR} />
          )}
        </span>
        {checking
          ? copy.address.historyChecking
          : blocked
          ? blocked.reason?.message ?? copy.address.screening.blocked
          : failed
          ? copy.address.screening.unreachable
          : knownCopy?.title ?? (rated && privacyCopy.meter[rated.level])}
      </span>
      {!checking && blocked && <ScreeningBlockedReport address={blocked.address} flow="withdraw" />}
      {!checking && !blocked && failed && (
        <p className={styles.retry}>
          <button type="button" className="zkm-btn-reset ww-deposit-sheet__check" onClick={onRetry}>
            {copy.address.screening.retry}
            <img src={loopRightIcon} alt="" width={11} height={11} />
          </button>
        </p>
      )}
      {knownCopy && <p>{knownCopy.body}</p>}
      {summary && <p>{summary}</p>}
      {rated && explorer && (
        <p>
          {copy.address.etherscan}{" "}
          <a href={explorer} target="_blank" rel="noreferrer">
            {copy.address.openEtherscan} <Icon name="arrow-square-out" size={12} />
          </a>
        </p>
      )}
    </div>
  )
}
