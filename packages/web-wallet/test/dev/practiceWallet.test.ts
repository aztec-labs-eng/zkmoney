// @vitest-environment-options {"url":"http://localhost/?=demo"}
import { createPace } from "@obsidion/core/cadence"
import { selectEntry } from "@obsidion/front-core"
import { afterEach, expect, it, vi } from "vitest"
import { resolveBootConfig } from "../../src/config/env"
import { demoBootInput } from "../../src/app/practice/demoProfile"
import { DEMO_COMPLETE_ADDRESS, DEMO_L2_TOKEN } from "../../src/app/practice/demoFixtures"
import { seedPracticeWallet } from "../../src/app/practice/seedPracticeWallet"
import { closeSession, openedSession } from "../../src/session/session"
import {
  closeWalletStore,
  openWalletStore,
  walletStorage,
} from "../../src/platform/storage/walletStorage"

vi.hoisted(() => vi.stubEnv("VITE_SIGNUP_DEMO", "true"))

const originalFetch = globalThis.fetch
afterEach(() => {
  closeSession()
  globalThis.fetch = originalFetch
})

it("opens a populated practice account without an unlocked signer or persisted database", async () => {
  await openWalletStore("reserved-account", { persistent: true })
  await walletStorage.commitItem("webwallet.existing-account", "reservation")
  await closeWalletStore()
  const boot = await resolveBootConfig({ ...demoBootInput({}), demoStorage: false })
  const page = await seedPracticeWallet(boot, createPace())
  const session = openedSession.get()!
  expect(session.identity.get().value?.handle).toBe("river-demo")
  expect(page.device.get().msk).toBeNull()
  expect(await page.auth.sessionKeys()).toBeUndefined()
  expect(page.wagmi.connectors).toEqual([])
  expect(
    selectEntry(
      session.balanceStore!.view.get(),
      `${session.network}:${DEMO_COMPLETE_ADDRESS}`,
      DEMO_L2_TOKEN,
    )?.atomic,
  ).toBe(100n * 10n ** 18n)
  expect(page.activeTab.lifecycle).toBeUndefined()
  expect(session.savingsLine.get().lines[0]?.position?.value).toBe(25n * 10n ** 18n)
  expect(await session.requests.get("req_demo_in")).toMatchObject({
    contactTag: "mira-demo",
    direction: "incoming",
    status: "pending",
  })
  expect(await session.withdrawals.get("wdraw_demo_5")).toMatchObject({ phase: "done" })
  expect(walletStorage.getItem("webwallet.existing-account")).toBeNull()
  await closeWalletStore()
  await openWalletStore("reserved-account", { persistent: true })
  expect(walletStorage.getItem("webwallet.existing-account")).toBe("reservation")
}, 30000)
