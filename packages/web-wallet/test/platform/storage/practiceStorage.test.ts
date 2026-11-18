// @vitest-environment-options {"url":"http://localhost/?=demo"}
import { memoryBackend, openDatabase } from "@obsidion/front-core"
import { expect, it, vi } from "vitest"
import { deviceState } from "../../../src/platform/storage/deviceKeys"
import { deviceStorage } from "../../../src/platform/storage/rollupStorage"
import { removeOlderAnalyticsIds } from "../../../src/platform/storage/storageMigrations/analyticsIds"
import { removeOldWalletKeys } from "../../../src/platform/storage/storageMigrations/oldLocalStorage"
import { tabStash } from "../../../src/platform/storage/tabStash"

vi.hoisted(() => vi.stubEnv("VITE_SIGNUP_DEMO", "true"))

it("keeps practice state in the document without reading or migrating this browser's data", async () => {
  localStorage.setItem("webwallet.theme", "light")
  localStorage.setItem("webwallet.hide-balances", "true")
  localStorage.setItem("webwallet.unresolved-payments", '{"account":{"at":1,"submission":"old"}}')
  localStorage.setItem("zkm_sid", "original")
  localStorage.setItem("webwallet.msk", "fixture")
  sessionStorage.setItem("obsidion.pending-connect", "original")

  expect(deviceStorage.getItem("webwallet.theme")).toBeNull()
  expect(tabStash.get("obsidion.pending-connect")).toBeNull()
  deviceStorage.setItem("webwallet.theme", "dark")
  tabStash.set("obsidion.pending-connect", "practice")
  expect(deviceStorage.getItem("webwallet.theme")).toBe("dark")
  expect(tabStash.get("obsidion.pending-connect")).toBe("practice")
  deviceStorage.removeItem("webwallet.theme")
  tabStash.remove("obsidion.pending-connect")

  const device = deviceState(openDatabase(memoryBackend()))
  await device.load()
  expect(device.get()).toMatchObject({
    loaded: true,
    hideBalances: false,
    unresolvedPayments: new Map(),
  })
  removeOlderAnalyticsIds()
  removeOldWalletKeys("7")
  expect(localStorage.getItem("webwallet.theme")).toBe("light")
  expect(localStorage.getItem("zkm_sid")).toBe("original")
  expect(localStorage.getItem("webwallet.msk")).toBe("fixture")
  expect(sessionStorage.getItem("obsidion.pending-connect")).toBe("original")
})
