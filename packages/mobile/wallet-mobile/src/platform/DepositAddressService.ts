/**
 * Deposit Address Service
 *
 * Fetches a fresh stealth deposit address from the ENS gateway
 * for a given user tag. Each call returns a new unique CREATE2 address.
 */

import type { Address } from "viem"
import { fetchWithTimeout } from "./fetchWithTimeout"

const DEPOSIT_ADDRESS_FETCH_TIMEOUT_MS = 15_000

export class DepositAddressService {
  constructor(
    private gatewayUrl: string,
    private timeoutMs: number = DEPOSIT_ADDRESS_FETCH_TIMEOUT_MS,
  ) {}

  async getDepositAddress(tag: string): Promise<Address> {
    const url = `${this.gatewayUrl}/deposit-address/${encodeURIComponent(tag)}`
    console.log("[DepositAddress] Fetching deposit address for tag:", tag, "url:", url)

    const res = await fetchWithTimeout(url, this.timeoutMs)
    console.log("[DepositAddress] Response status:", res.status)

    if (!res.ok) {
      const error = await res.json().catch(() => ({ error: res.statusText }))
      console.error("[DepositAddress] Error:", error)
      throw new Error(`Failed to get deposit address: ${error.error || res.statusText}`)
    }

    const data = await res.json()
    console.log("[DepositAddress] Response:", data)

    if (!data.depositAddress) {
      throw new Error("No deposit address returned from gateway")
    }

    return data.depositAddress as Address
  }
}
