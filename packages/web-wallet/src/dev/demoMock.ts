import type { Address } from "viem"
import { bestEffort } from "@obsidion/core/errors"
import { clockPasses, type BridgeInProvider, type Session } from "@obsidion/front-core"
import type { WebWalletConfig } from "../config/env"
import type { PageScreens } from "../app/sessionDeps"
import type { PageLoaders } from "@obsidion/wallet-features/flows/pageChain"
import { acrossBridge } from "@obsidion/wallet-features/flows/walletChains"
import type { SavedL1Wallet } from "@obsidion/front-core"
import type { SipaPredictions } from "./fakeL1Rpc"
import type { ShownAddress } from "@obsidion/wallet-features/sipa/depositTarget"

export interface DemoMock {
  loaders: Partial<PageLoaders>
  bridgeInProvider?: BridgeInProvider
  connected: boolean
  balance?: bigint
  demoDepositAddress?: (tag: string) => ShownAddress
  seed(session: Session, predictions: SipaPredictions): Promise<PageScreens>
}

export const savedWallet = (
  name: string,
  address: Address,
  provider = "manual",
): SavedL1Wallet => ({
  name,
  address,
  entry: {
    name,
    address,
    addressKind: "ethereum-l1",
    l1Wallet: { provider, provenance: "saved-recipient" },
  },
})

export async function seedSavedWallets(session: Session, wallets: SavedL1Wallet[]): Promise<void> {
  for (const { name, address, entry } of wallets)
    await session.contacts?.upsertL1WalletContact({
      name: name ?? entry.name,
      address,
      provider: entry.l1Wallet!.provider,
      walletName: name,
      provenance: entry.l1Wallet!.provenance,
    })
}

export function playJourney(
  session: Session,
  steps: { at: number; run: () => Promise<unknown> }[],
) {
  const { now, seconds } = session.page
  for (const { at, run } of steps)
    void clockPasses(seconds, now() + at).then(() => {
      if (session.leaving.get() === "no") void bestEffort("unknown", run())
    })
}

export function chainFor(
  network: string | null,
  bridged: boolean,
  config: Pick<WebWalletConfig, "l1ChainId" | "features">,
): number {
  const l1 = config.l1ChainId
  const chains = acrossBridge(config)?.chains ?? []
  const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "")
  if (network) {
    if (["ethereum", "l1", "mainnet", String(l1)].includes(slug(network))) return l1
    const match = chains.find(
      (c) => String(c.chainId) === network || slug(c.name).startsWith(slug(network)),
    )
    if (match) return match.chainId
  }
  return bridged ? chains[0]?.chainId ?? l1 : l1
}
