// What a deposit pass waits for before it reads the account's events on each table row's token.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  keyedService,
  type KeyedService,
  type Service,
  type SipaDiscovery,
  type SipaRow,
} from "@obsidion/front-core/headless"
import type { ContractService, ObsidionWallet } from "@obsidion/sdk"

/**
 * The SIPA discovery a deposit pass waits for, ready only once every table row's token has its
 * immutables stored. A pass reads events on each row's token, and once the account holds a note of
 * one, such as a Savings share, that token's sync fails without them. A Savings lookup stores the
 * Savings tokens' immutables too, but nothing orders it before a pass. A failed store is tried again
 * when the next pass asks.
 */
export function scanDiscovery(deps: {
  wallet: Service<ObsidionWallet>
  contractService: Service<ContractService>
  /** The table's rows, whose tokens a pass reads events on. */
  rows(): Promise<readonly Pick<SipaRow, "l2Token">[]>
  discovery(): Service<SipaDiscovery>
}): KeyedService<[], SipaDiscovery> {
  return keyedService(
    "scanDiscovery",
    { from: [deps.wallet, deps.contractService], retry: "manual" },
    async (_, [wallet, contractService], signal) => {
      const tokens = new Set((await deps.rows()).map((row) => row.l2Token.toLowerCase()))
      await Promise.all(
        [...tokens].map((token) =>
          wallet.ensureTokenImmutablesStored(contractService, AztecAddress.fromStringUnsafe(token)),
        ),
      )
      return deps.discovery().ready(signal)
    },
  )
}
