import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"
import {
  acquireUpgradeLock,
  checkUpgradeLock,
  markCreatedHere,
  markNewAccountHere,
  markRotatedHere,
  recordRetiredSourceRead,
  releaseUpgradeLock,
  retiredSourceCandidate,
  retiredSourceSettled,
  upgradeLock,
} from "@obsidion/wallet-features/engine/migration/upgradeLock"
import { useUpgradeLock } from "../../../../src/features/migration/useUpgradeLock"
import { platformStorage } from "../../../../src/platform/storage/platformStorage"
import { closeWalletStore, openWalletStore } from "../../../../src/platform/storage/walletStorage"
import { webStorage } from "../../../../src/platform/storage/WebStorageAdapter"
import { sandboxProfile } from "../../../fixtures/sandboxProfile"
import { testWalletDbs } from "../../../support/fakeWalletDb"
import { sandboxConfig } from "../../../support/seedBootConfig"

const ACCOUNT = "0xabc"
const SOURCE = "0x" + "05".repeat(20)

const config = await sandboxConfig()
const page = { config, platform: { storage: platformStorage } }

/** Fails the next save once `save` is called; reads see its writes until then. */
function failNextSave(error: Error): { save: () => void } {
  const held = { save: () => {} }
  testWalletDbs().onApply = async () => {
    testWalletDbs().onApply = undefined
    await new Promise<void>((resolve) => (held.save = resolve))
    throw error
  }
  return held
}

describe("the upgrade lock", () => {
  it("reads as held until its release is saved, and stays held when saving fails", async () => {
    await acquireUpgradeLock(page, ACCOUNT, 7n)
    const full = new Error("disk full")
    const held = failNextSave(full)

    const released = releaseUpgradeLock(page, ACCOUNT)
    await vi.waitFor(() => expect(testWalletDbs().onApply).toBeUndefined())
    expect(upgradeLock(page, ACCOUNT)).toEqual({ state: "held", main: 7n })
    held.save()
    await expect(released).rejects.toBe(full)
    expect(upgradeLock(page, ACCOUNT)).toEqual({ state: "held", main: 7n })

    await releaseUpgradeLock(page, ACCOUNT)
    expect(upgradeLock(page, ACCOUNT)).toEqual({ state: "released" })
  })

  it("has a second take wait on the first one's save, so neither holds when it fails", async () => {
    const full = new Error("disk full")
    const held = failNextSave(full)

    const first = acquireUpgradeLock(page, ACCOUNT, 7n)
    const second = acquireUpgradeLock(page, ACCOUNT, 7n)
    await vi.waitFor(() => expect(testWalletDbs().onApply).toBeUndefined())
    held.save()
    await expect(first).rejects.toBe(full)
    await expect(second).rejects.toBe(full)
    expect(upgradeLock(page, ACCOUNT)).toEqual({ state: "pending" })
  })

  it("stays held while a run the account saved here is unfinished, wherever its source is", async () => {
    const RUN = `metadata-migration/${config.oxideProfile.portal.toLowerCase()}/${
      "0x" + "03".repeat(20)
    }/${ACCOUNT}`
    await webStorage.setItem("metadata-migration/runs", JSON.stringify([RUN]))
    await webStorage.setItem(RUN, JSON.stringify({ phase: "arriving" }))
    await acquireUpgradeLock(page, ACCOUNT, 7n)

    await expect(releaseUpgradeLock(page, ACCOUNT)).rejects.toThrow()
    expect(upgradeLock(page, ACCOUNT)).toEqual({ state: "held", main: 7n })

    await webStorage.setItem(RUN, JSON.stringify({ phase: "done" }))
    await releaseUpgradeLock(page, ACCOUNT)
    expect(upgradeLock(page, ACCOUNT)).toEqual({ state: "released" })
  })

  it("keeps the figure the first start held", async () => {
    await acquireUpgradeLock(page, ACCOUNT, 7n)
    await acquireUpgradeLock(page, ACCOUNT, 9n)

    expect(upgradeLock(page, ACCOUNT)).toEqual({ state: "held", main: 7n })
  })

  it("stays unread until the account's runs are read", async () => {
    let read = () => false
    function Probe() {
      const { checked } = useUpgradeLock("0xdef")
      read = () => checked
      return null
    }
    ;(await import("../../../support/session")).openTestSession({ config })
    const root = createRoot(document.createElement("div"))
    act(() => root.render(createElement(Probe)))
    await closeWalletStore()

    await act(async () => expect(checkUpgradeLock(page, "0xdef")).rejects.toThrow())
    expect(read()).toBe(false)
    await openWalletStore(sandboxProfile().shared.rollupVersion, { persistent: false })
    await act(async () => checkUpgradeLock(page, "0xdef"))
    expect(read()).toBe(true)
    act(() => root.unmount())
  })
})

describe("a source on another rollup", () => {
  const tip = (number: bigint) => ({ number, hash: `0x${number.toString(16)}` })
  const empty = (number: bigint, priorFinal: boolean) => ({
    empty: true as const,
    tip: tip(number),
    priorFinal,
  })

  it("settles only once the account is current here", async () => {
    await acquireUpgradeLock(page, ACCOUNT, 7n)
    recordRetiredSourceRead(page, ACCOUNT, SOURCE, empty(100n, false))
    recordRetiredSourceRead(page, ACCOUNT, SOURCE, empty(200n, true))
    expect(retiredSourceSettled(page, ACCOUNT, SOURCE)).toBe(false)

    await releaseUpgradeLock(page, ACCOUNT)
    recordRetiredSourceRead(page, ACCOUNT, SOURCE, empty(300n, false))
    expect(retiredSourceSettled(page, ACCOUNT, SOURCE)).toBe(false)
    recordRetiredSourceRead(page, ACCOUNT, SOURCE, empty(400n, true))
    expect(retiredSourceSettled(page, ACCOUNT, SOURCE)).toBe(true)
    expect(retiredSourceSettled(page, ACCOUNT, "0x" + "06".repeat(20))).toBe(false)
  })

  it("keeps the block that closed its latest empty read until that block is final", async () => {
    await releaseUpgradeLock(page, ACCOUNT)
    recordRetiredSourceRead(page, ACCOUNT, SOURCE, empty(100n, false))
    expect(retiredSourceCandidate(page, ACCOUNT, SOURCE)).toEqual(tip(100n))
    recordRetiredSourceRead(page, ACCOUNT, SOURCE, empty(150n, false))
    expect(retiredSourceCandidate(page, ACCOUNT, SOURCE)).toEqual(tip(150n))
    expect(retiredSourceSettled(page, ACCOUNT, SOURCE)).toBe(false)

    recordRetiredSourceRead(page, ACCOUNT, SOURCE, empty(200n, true))
    expect(retiredSourceSettled(page, ACCOUNT, SOURCE)).toBe(true)
    expect(retiredSourceCandidate(page, ACCOUNT, SOURCE)).toBeUndefined()
  })

  it("starts over after a read that finds funds again", async () => {
    await releaseUpgradeLock(page, ACCOUNT)
    recordRetiredSourceRead(page, ACCOUNT, SOURCE, empty(100n, false))
    recordRetiredSourceRead(page, ACCOUNT, SOURCE, { empty: false })
    expect(retiredSourceCandidate(page, ACCOUNT, SOURCE)).toBeUndefined()

    // No earlier empty read is held, so nothing can be final yet.
    recordRetiredSourceRead(page, ACCOUNT, SOURCE, empty(200n, true))
    expect(retiredSourceSettled(page, ACCOUNT, SOURCE)).toBe(false)
    expect(retiredSourceCandidate(page, ACCOUNT, SOURCE)).toEqual(tip(200n))
  })

  it("is settled for a new account made here", () => {
    markNewAccountHere(page, ACCOUNT)

    expect(upgradeLock(page, ACCOUNT)).toEqual({ state: "released" })
    expect(retiredSourceSettled(page, ACCOUNT, SOURCE)).toBe(true)
  })

  it("is not settled for an account a passkey rotation made here, which keeps its keys", () => {
    markCreatedHere(page, ACCOUNT)

    expect(retiredSourceSettled(page, ACCOUNT, SOURCE)).toBe(false)
  })

  it("is settled for the account a backup add moved a new account made here to", () => {
    markNewAccountHere(page, ACCOUNT)
    markRotatedHere(page, ACCOUNT, "0xdef")

    expect(upgradeLock(page, "0xdef")).toEqual({ state: "released" })
    expect(retiredSourceSettled(page, "0xdef", SOURCE)).toBe(true)
  })

  it("keeps what the account a backup add moved had settled, and reads the rest", async () => {
    await releaseUpgradeLock(page, ACCOUNT)
    recordRetiredSourceRead(page, ACCOUNT, SOURCE, empty(100n, false))
    recordRetiredSourceRead(page, ACCOUNT, SOURCE, empty(200n, true))
    const other = "0x" + "06".repeat(20)
    recordRetiredSourceRead(page, ACCOUNT, other, empty(100n, false))

    markRotatedHere(page, ACCOUNT, "0xDEF")

    expect(upgradeLock(page, "0xdef")).toEqual({ state: "released" })
    expect(retiredSourceSettled(page, "0xdef", SOURCE)).toBe(true)
    expect(retiredSourceSettled(page, "0xdef", other)).toBe(false)
  })

  it("leaves the account a backup add moved an account not yet current here to unread", async () => {
    await acquireUpgradeLock(page, ACCOUNT, 7n)

    markRotatedHere(page, ACCOUNT, "0xdef")

    expect(upgradeLock(page, "0xdef")).toEqual({ state: "pending" })
  })

  it("is not settled for an account that upgraded here, before any read", async () => {
    await releaseUpgradeLock(page, ACCOUNT)

    expect(retiredSourceSettled(page, ACCOUNT, SOURCE)).toBe(false)
  })
})
