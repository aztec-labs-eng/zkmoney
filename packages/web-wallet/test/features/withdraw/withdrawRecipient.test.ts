/**
 * Which address the withdraw flow pays when a wallet connects or switches account, and which
 * recipient gets a wallet pill.
 */
import { describe, expect, it } from "vitest"
import { getAddress } from "viem"
import {
  connectedRecipient,
  followOutcome,
  walletPillName,
} from "../../../src/features/withdraw/WithdrawFlow/walletRecipient"

const [A, B, TYPED] = ["11", "22", "33"].map((byte) => getAddress(`0x${byte.repeat(20)}`))

describe("connectedRecipient", () => {
  it("pays the connected account under the wallet's name", () => {
    expect(connectedRecipient(A.toLowerCase(), [], "Rainbow")).toEqual({
      recipient: A,
      name: "Rainbow",
    })
  })

  it("prefers the saved name over the wallet's", () => {
    const saved = [{ address: A.toLowerCase(), name: "Savings" }]
    expect(connectedRecipient(A, saved, "Rainbow").name).toBe("Savings")
  })
})

describe("followOutcome", () => {
  const onAmount = { onAmount: true, settling: false }

  it("waits while the wallet is still on the account the pick started from", () => {
    expect(followOutcome({ from: A }, { ...onAmount, connected: A, settling: true })).toBe("wait")
  })

  it("lands on another account the wallet switches to", () => {
    expect(followOutcome({ from: A }, { ...onAmount, connected: B })).toBe("land")
    expect(followOutcome({ from: null }, { ...onAmount, connected: A })).toBe("land")
  })

  it("drops once the wallet settles without a new account", () => {
    expect(followOutcome({ from: A }, { ...onAmount, connected: A })).toBe("drop")
    expect(followOutcome({ from: A }, { ...onAmount, connected: null })).toBe("drop")
  })

  it("drops off the amount step, even on a new account", () => {
    const off = { onAmount: false, settling: true }
    expect(followOutcome({ from: A }, { ...off, connected: B })).toBe("drop")
  })
})

describe("walletPillName", () => {
  const wallet = {
    saved: false,
    savedName: undefined,
    connected: A,
    walletName: "Rainbow",
    etherfi: false,
    fallback: "Wallet",
  }

  it("never gives a typed address a pill", () => {
    expect(walletPillName(TYPED, wallet)).toBeUndefined()
  })

  it("names the connected account after its wallet, or the fallback", () => {
    expect(walletPillName(A, wallet)).toBe("Rainbow")
    expect(walletPillName(A, { ...wallet, walletName: null })).toBe("Wallet")
  })

  it("names a saved wallet by its saved name, over the connected wallet's", () => {
    expect(walletPillName(A, { ...wallet, saved: true, savedName: "Savings" })).toBe("Savings")
    expect(walletPillName(TYPED, { ...wallet, saved: true, savedName: "Ledger" })).toBe("Ledger")
  })

  it("names an unnamed saved wallet by the fallback, not the connected wallet's name", () => {
    expect(walletPillName(TYPED, { ...wallet, saved: true })).toBe("Wallet")
  })

  it("gives the ether.fi Cash contact no pill", () => {
    expect(
      walletPillName(A, { ...wallet, saved: true, savedName: "ether.fi Cash", etherfi: true }),
    ).toBe(undefined)
  })
})
