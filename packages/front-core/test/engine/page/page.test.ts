// @vitest-environment node
/** The engine's page, built from its platform alone: no DOM is in reach of this suite. */
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/sdk"
import { expect, it, vi } from "vitest"
import { openPage, type WalletPlatform } from "../../../src/engine/page/page"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"

const platform = (overrides: Partial<WalletPlatform> = {}): WalletPlatform => ({
  databaseBackend: memoryBackend(),
  contractStorage: {} as never,
  visible: memoryStore(true).readonly,
  pace: createPace(),
  now: () => Date.now(),
  startedAt: 0,
  // The page hands its host to the flows and asks none of it itself.
  passkey: {} as never,
  session: {} as never,
  navigation: {} as never,
  storage: {} as never,
  generations: {} as never,
  errors: {} as never,
  telemetry: {} as never,
  identityMap: {} as never,
  authErrors: {} as never,
  l1Wallet: {} as never,
  l1: {} as never,
  ...overrides,
})

const open = (overrides?: Partial<WalletPlatform>) =>
  openPage(platform(overrides), {
    network: Network.SANDBOX,
    contractServiceOptions: { source: "profile" } as never,
  })

it("polls on its platform's pace and visibility", () => {
  const pace = createPace()
  const visible = memoryStore(false).readonly
  const page = open({ pace, visible })
  expect(page.pace).toBe(pace)
  expect(page.visible).toBe(visible)
})

it("counts the page as active from its platform's start until the host says when", () => {
  expect(open({ startedAt: 1_234 }).activeSince.get()).toBe(1_234)
})

it("boots the wallet once wanted after the host opens its store, never on a want before", async () => {
  const page = open()
  const create = vi.fn(() => new Promise<never>(() => {}))
  page.wantWallet()
  page.openWallet(create)
  await Promise.resolve()
  expect(create).not.toHaveBeenCalled()
  expect(page.walletWanted.get()).toBe(false)
  page.wantWallet()
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
  expect(page.walletWanted.get()).toBe(true)
})

it("hands the host's boot the page's contract service", async () => {
  const page = open()
  const create = vi.fn(() => new Promise<never>(() => {}))
  page.openWallet(create)
  page.wantWallet()
  await vi.waitFor(() => expect(create).toHaveBeenCalledWith(expect.any(Function)))
})

it("boots the wallet for a flow that waits on it, once the store opens", async () => {
  const page = open()
  const create = vi.fn(() => new Promise<never>(() => {}))
  page.openWallet(create)
  void page.wallet.ready()
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
  expect(page.walletWanted.get()).toBe(true)
})

it("stops the PXE of a wallet it lets go", async () => {
  const page = open()
  const stopped = vi.fn(async () => {})
  page.openWallet(async () => ({ pxe: { stop: stopped } } as never))
  page.wantWallet()
  await page.wallet.ready()
  page.wallet.close()
  await vi.waitFor(() => expect(stopped).toHaveBeenCalledOnce())
})
