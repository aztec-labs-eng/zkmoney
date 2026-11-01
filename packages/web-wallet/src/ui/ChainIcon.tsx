import type { ReactNode } from "react"
import ethereum from "../assets/chains/ethereum.svg"
import base from "../assets/chains/base.svg"
import arbitrum from "../assets/chains/arbitrum.svg"
import optimism from "../assets/chains/optimism.svg"
import polygon from "../assets/chains/polygon.svg"
import hyperevm from "../assets/chains/hyperevm.svg"

/** Mainnet and testnet ids share a logo; a chain without one shows its initial. */
const CHAIN_LOGOS: Record<number, string> = {
  1: ethereum,
  11155111: ethereum,
  31337: ethereum,
  8453: base,
  84532: base,
  42161: arbitrum,
  421614: arbitrum,
  10: optimism,
  11155420: optimism,
  137: polygon,
  80002: polygon,
  999: hyperevm,
  998: hyperevm,
}

export function ChainIcon({
  chainId,
  name,
  size = 32,
}: {
  chainId: number
  name: string
  size?: number
}) {
  const logo = CHAIN_LOGOS[chainId]
  return logo ? (
    <img className="ww-chain-icon" src={logo} alt="" width={size} height={size} />
  ) : (
    <span
      className="ww-chain-icon ww-chain-icon--initial"
      style={{ width: size, height: size }}
      aria-hidden
    >
      {name.charAt(0)}
    </span>
  )
}

/** Overlapping round icons: the chains a bridge serves, or the coins an address takes. */
export function IconStack({ children }: { children: ReactNode }) {
  return <span className="ww-icon-stack">{children}</span>
}
