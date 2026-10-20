import { Icon } from "@obsidion/web-ds"
import { usdAtomic } from "../../ui/format"
import { formatApy, formatAztec } from "./stakingFormat"
import { useStaking } from "./stakingState"
import { unstakeLines } from "./unstakeCopy"

/** Home's staking card: the position and its earnings, stakes and unstakes in progress, or a call to stake. */
export function StakingCard({
  onStake,
  onUnstake,
  hidden,
}: {
  onStake: () => void
  onUnstake?: () => void
  hidden?: boolean
}) {
  const { source, position, pending, unstaking, unstakes, waitDays, refresh } = useStaking()
  if (!source) return null
  const held = position && position.shares > 0n
  const earned =
    position?.costBasis !== undefined && position.assets > position.costBasis
      ? position.assets - position.costBasis
      : undefined
  const mask = (text: string) => (hidden ? "••••" : text)
  const apy = position?.apy ? formatApy(position.apy) : undefined
  const withApy = (text: string) => (apy ? `${text} · ${apy}` : text)

  return (
    <section className="ww-savings__card" data-testid="staking-card">
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-savings__token"
        onClick={onStake}
      >
        <span className="ww-savings__glyph" aria-hidden>
          <Icon name="earn" size={18} />
        </span>
        <span>
          <b>{held ? mask(formatAztec(position.assets)) : "Stake AZTEC"}</b>
          <small>
            {held
              ? withApy(
                  earned !== undefined
                    ? mask(`+${formatAztec(earned)} earned`)
                    : "Staked with Aztec validators",
                )
              : apy ?? "Earn staking rewards on any amount"}
          </small>
        </span>
        <Icon name="chevron-right" size={16} />
      </button>
      {held && unstaking && onUnstake && (
        <button
          type="button"
          className="zkm-btn-reset ww-staking__unstake"
          data-testid="staking-unstake"
          onClick={onUnstake}
        >
          Unstake
        </button>
      )}
      {unstakes
        .flatMap((view) => unstakeLines(view, Date.now(), waitDays))
        .map((line) => (
          <p
            key={line.key}
            className={`ww-sheet__note ww-staking__line${
              line.tone === "warning" ? " ww-staking__line--warning" : ""
            }`}
            data-testid="unstake-line"
          >
            {line.text}
            {line.retry && unstaking && (
              <>
                {" "}
                <button
                  type="button"
                  className="zkm-btn-reset"
                  onClick={() => {
                    const id = line.key.split(":")[0]!
                    unstaking
                      .retry(id)
                      .then(refresh, (err) => console.warn("[staking] retry failed:", err))
                  }}
                >
                  Try again
                </button>
                <small> Only one attempt can go through.</small>
              </>
            )}
          </p>
        ))}
      {pending.map((record) => (
        <p key={record.localId} className="ww-sheet__note" data-testid="staking-pending">
          {record.phase === "recoverable"
            ? `A ${usdAtomic(
                BigInt(record.rawAmount ?? "0"),
              )} stake could not run. Recover it from your activity.`
            : `Staking ${usdAtomic(BigInt(record.rawAmount ?? "0"))}…`}
        </p>
      ))}
    </section>
  )
}
