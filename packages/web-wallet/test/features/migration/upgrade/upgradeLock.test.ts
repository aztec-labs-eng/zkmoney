import { createUpgradeLocks, loadRecords } from "@obsidion/front-core"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, describe, expect, it } from "vitest"
import {
  acquireUpgradeLock,
  checkUpgradeLock,
  markCreatedHere,
  markNewAccountHere,
  recordRetiredSourceRead,
  releaseUpgradeLock,
  retiredSourceSettled,
  upgradeLock,
  upgradeLockNow,
  useUpgradeLock,
} from "../../../../src/features/migration/upgradeLock"
import { pageSessionDeps } from "../../../../src/app/sessionDeps"
import { openSession, type Session } from "../../../../src/session/session"
import { closeWalletStore, openWalletStore } from "../../../../src/platform/storage/walletStorage"
import { webStorage } from "../../../../src/platform/storage/WebStorageAdapter"
import { sandboxProfile } from "../../../fixtures/sandboxProfile"
import { openTestSession } from "../../../support/session"
import { sandboxConfig } from "../../../support/seedBootConfig"

const ACCOUNT = "0xabc"
const SOURCE = "0x" + "05".repeat(20)

const config = await sandboxConfig()
let own: Session
beforeEach(async () => {
  own = openTestSession({ config })
  await loadRecords(own.upgradeLocks.view)
})

describe("the upgrade lock", () => {
  it("stays held while a run the account saved here is unfinished, wherever its source is", async () => {
    const RUN = `metadata-migration/${config.oxideProfile.portal.toLowerCase()}/${
      "0x" + "03".repeat(20)
    }/${ACCOUNT}`
    await webStorage.setItem("metadata-migration/runs", JSON.stringify([RUN]))
    await webStorage.setItem(RUN, JSON.stringify({ phase: "arriving" }))
    await acquireUpgradeLock(own, ACCOUNT, 7n)

    await expect(releaseUpgradeLock(own, ACCOUNT)).rejects.toMatchObject({
      code: "migration.upgradeUnfinished",
    })
    expect(upgradeLock(own, ACCOUNT)).toEqual({ state: "held", main: 7n })

    await webStorage.setItem(RUN, JSON.stringify({ phase: "done" }))
    await releaseUpgradeLock(own, ACCOUNT)
    expect(upgradeLock(own, ACCOUNT)).toEqual({ state: "released" })
  })

  it("writes no release once its run has ended", async () => {
    await acquireUpgradeLock(own, ACCOUNT, 7n)

    await expect(releaseUpgradeLock(own, ACCOUNT, () => [], AbortSignal.abort())).rejects.toThrow()
    expect(upgradeLock(own, ACCOUNT)).toEqual({ state: "held", main: 7n })
  })

  it("is keyed to the deployment the profile pins, whatever the address's case", async () => {
    await acquireUpgradeLock(own, ACCOUNT.toUpperCase(), 7n)
    expect(upgradeLock(own, ACCOUNT)).toEqual({ state: "held", main: 7n })
    const repinned = {
      ...own,
      page: {
        ...own.page,
        config: {
          ...config,
          oxideProfile: { ...config.oxideProfile, portal: "0x" + "09".repeat(20) },
        },
      },
    }
    expect(upgradeLock(repinned, ACCOUNT)).toEqual({ state: "pending" })
  })

  it("stays unread until the account's runs are read", async () => {
    let read = () => false
    function Probe() {
      const { checked } = useUpgradeLock("0xdef")
      read = () => checked
      return null
    }
    const root = createRoot(document.createElement("div"))
    act(() => root.render(createElement(Probe)))
    await closeWalletStore()

    await act(async () => expect(checkUpgradeLock(own, "0xdef")).rejects.toThrow())
    expect(read()).toBe(false)
    await openWalletStore(sandboxProfile().shared.rollupVersion, { persistent: false })
    await act(async () => checkUpgradeLock(own, "0xdef"))
    expect(read()).toBe(true)
    act(() => root.unmount())
  })

  it("stays unread in a session whose saved locks have not loaded, though the page read its runs", async () => {
    await checkUpgradeLock(own, ACCOUNT)
    const handedOff = {
      page: own.page,
      upgradeLocks: createUpgradeLocks({ db: own.page.database }),
    }

    expect(upgradeLockNow(handedOff, ACCOUNT).checked).toBe(false)
    await loadRecords(handedOff.upgradeLocks.view)
    expect(upgradeLockNow(handedOff, ACCOUNT).checked).toBe(true)
  })
})

describe("a closed session", () => {
  it("stops hearing the page's locks", async () => {
    const closed = openSession(pageSessionDeps(own.page)(own.namespace))
    await loadRecords(closed.upgradeLocks.view)
    closed.close()

    await acquireUpgradeLock(own, "0xc1", 7n)
    expect(upgradeLock(own, "0xc1")).toEqual({ state: "held", main: 7n })
    expect(upgradeLock(closed, "0xc1")).toEqual({ state: "pending" })
  })
})

describe("a source on another rollup", () => {
  const empty = (number: bigint, priorFinal: boolean) => ({
    empty: true as const,
    tip: { number, hash: `0x${number.toString(16)}` },
    priorFinal,
  })

  it("settles only once the account is current here", async () => {
    await acquireUpgradeLock(own, ACCOUNT, 7n)
    await recordRetiredSourceRead(own, ACCOUNT, SOURCE, empty(100n, false))
    await recordRetiredSourceRead(own, ACCOUNT, SOURCE, empty(200n, true))
    expect(retiredSourceSettled(own, ACCOUNT, SOURCE)).toBe(false)

    await releaseUpgradeLock(own, ACCOUNT)
    await recordRetiredSourceRead(own, ACCOUNT, SOURCE.toUpperCase(), empty(300n, false))
    expect(retiredSourceSettled(own, ACCOUNT, SOURCE)).toBe(false)
    await recordRetiredSourceRead(own, ACCOUNT, SOURCE, empty(400n, true))
    expect(retiredSourceSettled(own, ACCOUNT, SOURCE)).toBe(true)
    expect(retiredSourceSettled(own, ACCOUNT, "0x" + "06".repeat(20))).toBe(false)
  })

  it("is settled for a new account made here", async () => {
    await markNewAccountHere(own, ACCOUNT)

    expect(upgradeLock(own, ACCOUNT)).toEqual({ state: "released" })
    expect(retiredSourceSettled(own, ACCOUNT, SOURCE)).toBe(true)
  })

  it("is not settled for an account a passkey rotation made here, which keeps its keys", async () => {
    await markCreatedHere(own, ACCOUNT)

    expect(upgradeLock(own, ACCOUNT)).toEqual({ state: "released" })
    expect(retiredSourceSettled(own, ACCOUNT, SOURCE)).toBe(false)
  })
})
