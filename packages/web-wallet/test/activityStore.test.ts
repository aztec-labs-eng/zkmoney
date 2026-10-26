import { describe, expect, it } from "vitest"
import { TRANSACTIONS_STORAGE_KEY, memoryStore, derived, prefixedKv } from "@obsidion/front-core"
import { kvContract } from "../../front-core/test/engine/kvContract"
import { getActivity } from "../src/platform/storage/activity"
import { setActiveStorageId } from "../src/platform/storage/activeStorage"
import {
  closeWalletStore,
  openWalletStore,
  walletStorage,
} from "../src/platform/storage/walletStorage"
import { testWalletDbs } from "./support/fakeWalletDb"

const VERSION = "kv-contract"

// The app reads walletStorage through a prefixed view, which batches its listeners.
kvContract(
  "walletStorage",
  async () => {
    await closeWalletStore()
    testWalletDbs().stored.delete(VERSION)
    await openWalletStore(VERSION, { persistent: true })
    return prefixedKv(walletStorage, "")
  },
  {
    reopen: async () => {
      await walletStorage.flush()
      await closeWalletStore()
      await openWalletStore(VERSION, { persistent: true })
      return prefixedKv(walletStorage, "")
    },
    failing: (on) => {
      testWalletDbs().onApply = on
        ? () => {
            throw new Error("disk full")
          }
        : undefined
    },
    stores: { memoryStore, derived },
  },
)

const token = {
  address: "0xt",
  name: "USD",
  symbol: "USD",
  decimals: 6,
  logo: "",
  amount: 1,
  price: 1,
}
const pending = (id: string) => ({
  id,
  operationId: id,
  action: "send" as const,
  token,
  amountAtomic: 1_000_000n,
  timestamp: 1,
  status: "pending" as const,
  txHash: "",
})

describe("the web activity store", () => {
  it("keeps each account's rows under its namespace", async () => {
    setActiveStorageId("acct-a")
    await walletStorage.flush()
    await getActivity().insertPending(pending("op-a"))
    expect(walletStorage.getItem("obsidion.acct-a.acct/activity/op-a")).not.toBeNull()

    setActiveStorageId("acct-b")
    await walletStorage.flush()
    expect(getActivity().rows.get()).toEqual([])
  })

  it("reads the account's legacy rows once, and opens again on a reopened database", async () => {
    setActiveStorageId("acct-c")
    await walletStorage.commitItem(
      `obsidion.acct-c.${TRANSACTIONS_STORAGE_KEY}`,
      JSON.stringify([{ ...pending("op-c"), amountAtomic: "1000000", id: undefined }]),
    )
    await getActivity().ready
    expect(getActivity().latest("op-c")?.amountAtomic).toBe(1_000_000n)

    const before = getActivity()
    await closeWalletStore()
    await openWalletStore(VERSION, { persistent: false })
    expect(getActivity()).not.toBe(before)
  })
})
