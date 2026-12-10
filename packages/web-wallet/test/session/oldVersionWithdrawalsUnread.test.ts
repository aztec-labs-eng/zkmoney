// Guard: the page-wide old-version withdrawals read as unread while storage refuses them, and Try
// again lists them. Its own file: the page-wide store loads once per module.
import { afterEach, expect, it, vi } from "vitest"
import { getOldVersionWithdrawalStore } from "@obsidion/wallet-features/flows/withdraw/oldVersionWithdrawals"
import { pageSessionDeps } from "../../src/app/sessionDeps"
import { writeDeviceKeys } from "../../src/platform/storage/deviceKeys"
import { webStorage } from "../../src/platform/storage/WebStorageAdapter"
import {
  closeWalletStore,
  openWalletStore,
  walletStorage,
} from "../../src/platform/storage/walletStorage"
import { activeNamespace, switchSession } from "../../src/session/session"
import { sandboxProfile } from "../fixtures/sandboxProfile"
import { reloadDevice, testCore, testPage, closeTestSession } from "../support/page"

afterEach(() => {
  closeTestSession()
  vi.restoreAllMocks()
})

it("reads an account's old-version withdrawals as unread while storage refuses them, and lists them once they are read again", async () => {
  await closeWalletStore()
  const page = testPage()
  await openWalletStore(sandboxProfile().shared.rollupVersion, { persistent: false })
  await reloadDevice()
  await walletStorage.commitItem(
    "obsidion.account-a.@obsidion/migration/old-version-withdrawals",
    JSON.stringify({
      w1: {
        id: "w1",
        startTime: 1,
        to: "0x1",
        feeUsd: "0",
        fromBlock: "0",
        refunds: [],
        phase: "done",
      },
    }),
  )
  await writeDeviceKeys(testCore().database, { storageId: "account-a" })
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const read = webStorage.getItem.bind(webStorage)
  let refused = false
  vi.spyOn(webStorage, "getItem").mockImplementation(async (key) => {
    if (refused || !key.endsWith("old-version-withdrawals")) return read(key)
    refused = true
    throw new Error("locked")
  })

  const session = switchSession(activeNamespace(testCore().device), pageSessionDeps(page))

  await vi.waitFor(() =>
    expect(session.feedBase.get()).toMatchObject({
      oldVersionWithdrawals: [],
      oldVersionWithdrawalsUnread: true,
    }),
  )

  await getOldVersionWithdrawalStore(webStorage).load()

  await vi.waitFor(() =>
    expect(session.feedBase.get()).toMatchObject({
      oldVersionWithdrawals: [{ id: "w1" }],
      oldVersionWithdrawalsUnread: false,
    }),
  )
})
