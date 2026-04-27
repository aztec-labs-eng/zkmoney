import { ZkJwtService, ZkJwtStorage, type IZkJwtRegistryCheck } from "@obsidion/front-core"
import type { IStorageAdapter } from "@obsidion/sdk"

import { asyncStorageAdapter } from "../adapters/AsyncStorageAdapter"
import { MobileZkJwtProver } from "./MobileZkJwtProver"

export interface CreateZkJwtServiceOptions {
  /** Persistent storage adapter; defaults to the shared AsyncStorage singleton. */
  adapter?: IStorageAdapter
  /**
   * Optional EmailRegistry gate. When supplied, cached proofs are validated
   * against the on-chain jwks_allowlist and aud_allowlist before reuse;
   * stale-key bundles are evicted so the UI falls back to OAuth + fresh
   * proof instead of attempting an on-chain revert.
   */
  registry?: IZkJwtRegistryCheck
}

/**
 * Construct a ZkJwtService wired with the mobile on-device prover and the
 * given persistent storage adapter.
 */
export function createZkJwtService(opts: CreateZkJwtServiceOptions = {}): ZkJwtService {
  const adapter = opts.adapter ?? asyncStorageAdapter
  return new ZkJwtService({
    prover: new MobileZkJwtProver(),
    storage: new ZkJwtStorage(adapter),
    registry: opts.registry,
  })
}
