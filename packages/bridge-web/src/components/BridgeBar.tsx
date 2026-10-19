import type { SourceChain } from "../config/chains"
import type { TokenSymbol } from "../config/tokens"
import { offeredTokens } from "../lib/route"

interface Props {
  chain: SourceChain
  token: TokenSymbol
  amount: string
  destination: string
  disabled?: boolean
  onToken: (t: TokenSymbol) => void
  onAmount: (v: string) => void
  onDestination: (v: string) => void
  onSubmit: () => void
}

/** The bar in the middle: amount, token, arrow, destination. */
export function BridgeBar({
  chain,
  token,
  amount,
  destination,
  disabled,
  onToken,
  onAmount,
  onDestination,
  onSubmit,
}: Props) {
  const tokens = offeredTokens(chain)
  return (
    <form
      className="bar"
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      <label className="bar-cell amount">
        <span className="sr-only">Amount</span>
        <input
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={amount}
          disabled={disabled}
          onChange={(e) => onAmount(e.target.value)}
          aria-label="Amount"
        />
      </label>

      <label className="bar-cell token">
        <span className="sr-only">Token</span>
        <select
          value={token}
          disabled={disabled}
          onChange={(e) => onToken(e.target.value as TokenSymbol)}
          aria-label="Token"
        >
          {tokens.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </label>

      <span className="bar-arrow" aria-hidden>
        →
      </span>

      <label className="bar-cell dest">
        <span className="sr-only">Destination</span>
        <input
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="zk.money tag"
          value={destination}
          disabled={disabled}
          onChange={(e) => onDestination(e.target.value)}
          aria-label="Your zk.money tag"
        />
      </label>
      <button type="submit" className="sr-only" tabIndex={-1} aria-hidden>
        Submit
      </button>
    </form>
  )
}
