/**
 * The L1 wallet's connect picker, held to the same cases on `openL1Wallet` over wagmi's mock
 * connector and on the test fake the flow tests run on, so the fake can't drift from it. The cases
 * cover the picker only.
 */
import { describe, expect, it, onTestFinished } from "vitest"
import { getAddress, http } from "viem"
import { foundry } from "viem/chains"
import { createConfig, mock } from "wagmi"
import { connect } from "wagmi/actions"
import type { L1Wallet } from "@obsidion/front-core"
import { openL1Wallet } from "../../src/session/l1Wallet"
import { fakeL1Wallet } from "../support/fakeL1Wallet"
import { testErrors } from "../support/errors"

const A = getAddress(`0x${"a1".repeat(20)}`)

interface Side {
  wallet: L1Wallet
  /** A wallet connects with `A`. */
  connect(): Promise<void>
}

/** `openL1Wallet` over wagmi's mock connector, followed while the case runs. */
function real(): Side {
  const wagmi = createConfig({
    chains: [foundry],
    connectors: [mock({ accounts: [A] })],
    multiInjectedProviderDiscovery: false,
    transports: { [foundry.id]: http() },
    storage: null,
  })
  const wallet = openL1Wallet({ wagmi, report: testErrors().report })
  onTestFinished(wallet.view.subscribe(() => {}))
  return {
    wallet,
    connect: async () => void (await connect(wagmi, { connector: wagmi.connectors[0]! })),
  }
}

function fake(): Side {
  const l1 = fakeL1Wallet()
  return { wallet: l1.wallet, connect: async () => l1.connect(A) }
}

/** What `next` settled with by the next task, or "pending". */
const outcome = <T>(next: Promise<T>) =>
  Promise.race([next, new Promise<"pending">((resolve) => setTimeout(() => resolve("pending")))])

describe.each([
  ["openL1Wallet", real],
  ["the test fake", fake],
])("%s: the connect picker", (_, open) => {
  it("holds an ask until the picker shows for it, and a close with no wallet then ends the wait", async () => {
    const { wallet } = open()
    const next = wallet.connectAnother()
    expect(wallet.view.get()).toMatchObject({ account: null, pickerOpen: true })
    expect(wallet.view.get().reopen).toBeDefined()
    // RainbowKit's picker reports closed before it opens for the ask.
    wallet.pickerSeen(false)
    expect(wallet.view.get().pickerOpen).toBe(true)
    expect(wallet.view.get().reopen).toBeDefined()
    expect(await outcome(next)).toBe("pending")
    wallet.pickerSeen(true)
    expect(wallet.view.get()).toMatchObject({ pickerOpen: true, reopen: undefined })
    expect(await outcome(next)).toBe("pending")
    wallet.pickerSeen(false)
    await expect(next).resolves.toBeUndefined()
    expect(wallet.view.get().pickerOpen).toBe(false)
  })

  it("serves an ask from a picker that already shows", async () => {
    const { wallet } = open()
    wallet.pickerSeen(true)
    const next = wallet.connectAnother()
    expect(wallet.view.get()).toMatchObject({ pickerOpen: true, reopen: undefined })
    wallet.pickerSeen(false)
    await expect(next).resolves.toBeUndefined()
  })

  it("resolves with the wallet that connects while the picker shows, and leaves the picker as it was", async () => {
    const { wallet, connect } = open()
    const next = wallet.connectAnother()
    wallet.pickerSeen(true)
    await connect()
    await expect(next).resolves.toMatchObject({ account: A })
    expect(wallet.view.get()).toMatchObject({ account: A, pickerOpen: true })
    wallet.pickerSeen(false)
    expect(wallet.view.get()).toMatchObject({ account: A, pickerOpen: false })
  })

  it("ends an ask the picker never showed for once a wallet connects", async () => {
    const { wallet, connect } = open()
    const next = wallet.connectAnother()
    await connect()
    await expect(next).resolves.toMatchObject({ account: A })
    expect(wallet.view.get()).toMatchObject({ account: A, pickerOpen: false, reopen: undefined })
  })

  it("ends its ask when its signal aborts, so the picker doesn't open", async () => {
    const { wallet } = open()
    const screen = new AbortController()
    const next = wallet.connectAnother(screen.signal)
    screen.abort()
    await expect(next).resolves.toBeUndefined()
    expect(wallet.view.get()).toMatchObject({ pickerOpen: false, reopen: undefined })
  })
})
