import { Icon } from "@obsidion/web-ds"
import { usdAtomic } from "../../ui/format"
import { formatApy, formatAztec } from "./stakingFormat"
import { useStaking } from "./stakingState"

/** Home's staking card: the position and its earnings, stakes still on their way in, or a call to stake. */
export function StakingCard({ onStake, hidden }: { onStake: () => void; hidden?: boolean }) {
  const { source, position, pending } = useStaking()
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
