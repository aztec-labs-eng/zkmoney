// @vitest-environment node
/**
 * A mainnet registration SIPA may be funded in USDC or USDT, which the sweep swaps into DAI. The
 * Activity row keeps the token that funded it and normalizes the whole deposit into fee-token
 * units for the credit maths.
 */
import { describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import {
  fundingTransferRead,
  registrationFunding,
} from "../../../../src/features/registration/registrationFunding"
import { fakeClock, flush } from "../../../../../front-core/test/engine/taskTable"

const dai = { address: `0x${"d4".repeat(20)}` as Address, symbol: "DAI", decimals: 18 }
const usdc = { address: `0x${"a0".repeat(20)}` as Address, symbol: "USDC", decimals: 6 }
const FUNDER = `0x${"11".repeat(20)}` as Address
const TOPPER = `0x${"33".repeat(20)}` as Address
const transfer = (from: Address, amount: bigint, blockNumber: bigint) => ({
  from,
  amount,
  blockNumber,
  txHash: `0x${blockNumber.toString(16).padStart(64, "0")}` as `0x${string}`,
})

describe("registrationFunding", () => {
  it("sums a topped-up USDC deposit under its own token, funder first, normalized to DAI", () => {
    const funding = registrationFunding(
      [dai, usdc],
      [[], [transfer(FUNDER, 10_000_000n, 5n), transfer(TOPPER, 5_000_000n, 9n)]],
    )
    expect(funding).toEqual({
      from: FUNDER,
      txHash: transfer(FUNDER, 0n, 5n).txHash,
      token: usdc,
      amount: 15_000_000n,
      normalized: 15n * 10n ** 18n,
    })
  })

  it("folds a top-up in another token into the normalized total only", () => {
    const funding = registrationFunding(
      [dai, usdc],
      [[transfer(FUNDER, 10n * 10n ** 18n, 5n)], [transfer(TOPPER, 5_000_000n, 9n)]],
    )
    expect(funding).toMatchObject({
      token: dai,
      amount: 10n * 10n ** 18n,
      normalized: 15n * 10n ** 18n,
    })
    expect(registrationFunding([dai, usdc], [[], []])).toBeNull()
  })
})

describe("fundingTransferRead", () => {
  fakeClock()

  it("retries a failed read five times, 24 s apart, then waits for retry", async () => {
    const read = vi.fn(async (): Promise<null> => {
      throw new Error("rpc down")
    })
    const r = fundingTransferRead(read)
    await flush()
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(23_999)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(4 * 24_000)
    expect(read).toHaveBeenCalledTimes(6)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(read).toHaveBeenCalledTimes(6)
    expect(r.get().status).toBe("failed")
    read.mockResolvedValueOnce(null)
    r.retry()
    await flush()
    expect(read).toHaveBeenCalledTimes(7)
    expect(r.get()).toEqual({ status: "ready", value: null })
    r.close()
  })

  it("keeps one slow read in flight until it lands, reading nothing else meanwhile", async () => {
    let land!: (value: null) => void
    const read = vi.fn(() => new Promise<null>((resolve) => (land = resolve)))
    const r = fundingTransferRead(read)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(read).toHaveBeenCalledTimes(1)
    expect(r.get().status).toBe("pending")
    land(null)
    await flush()
    expect(r.get()).toEqual({ status: "ready", value: null })
    r.close()
  })
})
