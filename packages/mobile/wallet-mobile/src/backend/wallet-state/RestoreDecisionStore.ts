/**
 * RestoreDecisionStore — the per-env "fresh-device restore decided" flag (Unit 8
 * / R6).
 *
 * Backs the R6 gate: the first wallet-state backup is blocked until the user has
 * explicitly resolved the fresh-device restore prompt (either Restore or Not
 * now). The flag is a single per-env boolean under
 * `@obsidion/wallet-state/restore-decided/${env}`; an absent value means the
 * decision has NOT been made, so a brand-new install reads as "not decided" and
 * the backup stays blocked until the gate is cleared.
 *
 * `env` is the stable L2 network identity (`NetworkStorage.getNetwork().type`,
 * matching `WalletStateSourceImpl.env()`) so the decision is scoped per network —
 * deciding on testnet leaves mainnet undecided.
 *
 * Kept tiny and pure (only an injected `IStorageAdapter`, no native imports) so
 * it is fully unit-testable; the production wiring threads the shared
 * `AsyncStorageAdapter` through it.
 */

import type { IStorageAdapter } from "@obsidion/front-core"

const keyFor = (env: string): string => `@obsidion/wallet-state/restore-decided/${env}`

export class RestoreDecisionStore {
  constructor(private readonly storage: IStorageAdapter) {}

  /** Whether the fresh-device restore prompt has been resolved for this env. */
  async isDecided(env: string): Promise<boolean> {
    return (await this.storage.getItem(keyFor(env))) !== null
  }

  /** Record that the user resolved the prompt (Restore or Not now) for this env. */
  async markDecided(env: string): Promise<void> {
    await this.storage.setItem(keyFor(env), "1")
  }
}
