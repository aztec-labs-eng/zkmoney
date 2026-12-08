// What a deposit pass waits for before it reads the account's events on each table row's token.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Service, SipaDiscovery, SipaRow } from "@obsidion/front-core/headless"
import type { ContractService, ObsidionWallet } from "@obsidion/sdk"

/**
 * The SIPA discovery a deposit pass waits for, whose `ready()` first stores the immutables of every
 * table row's token. A pass reads events on each row's token, and once the account holds a note of
 * one, such as a Savings share, that token's sync fails without them. It reads the rows on every
 * pass, so a row the table gains later is stored before a pass reads it. The wallet stores each token
 * once, and a failed store is tried again on the next pass. A Savings lookup stores the Savings
 * tokens' immutables too, but nothing orders it before a pass.
 */
export function scanDiscovery(deps: {
  wallet: Service<ObsidionWallet>
  contractService: Service<ContractService>
  /** The table's rows, whose tokens a pass reads events on. */
  rows(): Promise<readonly Pick<SipaRow, "l2Token">[]>
  discovery(): Service<SipaDiscovery>
}): () => Service<SipaDiscovery> {
  return () => {
    const discovery = deps.discovery()
    return {
      ...discovery,
      async ready(signal) {
        const [wallet, contractService, rows] = await Promise.all([
          deps.wallet.ready(signal),
          deps.contractService.ready(signal),
          deps.rows(),
        ])
        const tokens = new Set(rows.map((row) => row.l2Token.toLowerCase()))
        await Promise.all(
          [...tokens].map((token) =>
            wallet.ensureTokenImmutablesStored(
              contractService,
              AztecAddress.fromStringUnsafe(token),
            ),
          ),
        )
        return discovery.ready(signal)
      },
      // The Session closes the discovery itself.
      close() {},
    }
  }
}
