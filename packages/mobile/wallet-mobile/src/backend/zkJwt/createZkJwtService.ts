import { ZkJwtService, ZkJwtStorage, type IStorageAdapter } from "@obsidion/front-core"

import { asyncStorageAdapter } from "../adapters/AsyncStorageAdapter"
import { MobileZkJwtProver } from "./MobileZkJwtProver"

/**
 * Construct a ZkJwtService wired with the mobile on-device prover and the
 * given persistent storage adapter (defaults to the shared AsyncStorage
 * singleton).
 */
export function createZkJwtService(adapter: IStorageAdapter = asyncStorageAdapter): ZkJwtService {
  return new ZkJwtService({
    prover: new MobileZkJwtProver(),
    storage: new ZkJwtStorage(adapter),
  })
}
