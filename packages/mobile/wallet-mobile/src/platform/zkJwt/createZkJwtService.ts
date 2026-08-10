import {
  ZkJwtService,
  ZkJwtStorage,
  type IZkJwtRegistryCheck,
  type IStorageAdapter,
} from "@obsidion/front-core"

import { MobileZkJwtProver } from "./MobileZkJwtProver"

export interface CreateZkJwtServiceOptions {
  /**
   * Persistent storage adapter. When omitted, the boot-primed
   * `ZkJwtStorage.get()` singleton (backed by the MSK-derived
   * EncryptedStorageAdapter) is used. Must be an EncryptedStorageAdapter —
   * the proof cache persists the user's email + Aztec address, so
   * ZkJwtStorage refuses a plain adapter.
   */
  adapter?: IStorageAdapter
  /**
   * Optional OidcKeyRegistry gate. When supplied, cached proofs are validated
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
  // Default to the boot-primed singleton; an explicit adapter (tests / web)
  // gets its own instance. Both paths run ZkJwtStorage's encrypted-adapter
  // brand check.
  const storage = opts.adapter ? new ZkJwtStorage(opts.adapter) : ZkJwtStorage.get()
  return new ZkJwtService({
    prover: new MobileZkJwtProver(),
    storage,
    registry: opts.registry,
  })
}
