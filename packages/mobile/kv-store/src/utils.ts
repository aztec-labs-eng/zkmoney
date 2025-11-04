import type { EthAddress } from "@aztec/foundation/eth-address"
import type { Logger } from "@aztec/foundation/log"

import type { AztecAsyncSingleton, AztecSingleton } from "./interfaces/singleton.js"
import type { AztecAsyncKVStore, AztecKVStore } from "./interfaces/store.js"
import { isSyncStore } from "./interfaces/utils.js"

/**
 * Clears the store if the rollup address does not match the one stored in the database.
 * This is to prevent data from being accidentally shared between different rollup instances.
 * @param store - The store to check
 * @param rollupAddress - The ETH address of the rollup contract
 * @returns A promise that resolves when the store is cleared, or rejects if the rollup address does not match
 */
export async function initStoreForRollup<T extends AztecKVStore | AztecAsyncKVStore>(
  store: T,
  rollupAddress: EthAddress,
  log?: Logger,
): Promise<T> {
  // console.log(`[initStoreForRollup] 🔄 Starting rollup initialization...`)

  if (!rollupAddress) {
    throw new Error("Rollup address is required")
  }

  // console.log(`[initStoreForRollup] 📝 Opening rollupAddress singleton...`)
  const rollupAddressValue =
    store.openSingleton<ReturnType<EthAddress["toString"]>>("rollupAddress")
  // console.log(`[initStoreForRollup] ✅ Singleton opened`)

  const rollupAddressString = rollupAddress.toString()
  //  console.log(`[initStoreForRollup] 🔍 Current rollup address: ${rollupAddressString}`)

  // console.log(`[initStoreForRollup] 📖 Retrieving stored rollup address...`)
  const storedRollupAddressString = isSyncStore(store)
    ? (rollupAddressValue as AztecSingleton<ReturnType<EthAddress["toString"]>>).get()
    : await (
        rollupAddressValue as AztecAsyncSingleton<ReturnType<EthAddress["toString"]>>
      ).getAsync()
  // console.log(
  //   `[initStoreForRollup] 📖 Stored rollup address: ${storedRollupAddressString ?? "undefined"}`,
  // )

  if (
    typeof storedRollupAddressString !== "undefined" &&
    storedRollupAddressString !== rollupAddressString
  ) {
    log?.warn(`Rollup address mismatch. Clearing entire database...`, {
      expected: rollupAddressString,
      found: storedRollupAddressString,
    })
    // console.log(`[initStoreForRollup] ⚠️  Rollup mismatch - clearing database...`)

    await store.clear()
    // console.log(`[initStoreForRollup] ✅ Database cleared`)
  }

  // console.log(`[initStoreForRollup] 💾 Setting rollup address in store...`)
  await rollupAddressValue.set(rollupAddressString)
  // console.log(`[initStoreForRollup] ✅ Rollup address set`)

  // console.log(`[initStoreForRollup] 🎉 Rollup initialization complete`)
  return store
}
