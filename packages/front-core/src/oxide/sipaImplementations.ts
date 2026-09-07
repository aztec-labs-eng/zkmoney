/**
 * The intent implementations a rollup version's SIPAs clone, memoized.
 *
 * One `SIPAFactory` serves every rollup version, so the version is part of the key: another
 * version's implementation derives the wrong address and prices the wrong fee. The factory pointer
 * — not the manifest's `depositSIPAImplementation` / `registrationSIPAImplementation` — is what a
 * new derivation follows, so a fee read against it can never disagree with the sweep the address it
 * priced will get. Retired generations are the historic probe's job and must not read these.
 *
 * A failed read is evicted: a settled rejection kept here would wedge every later caller on one
 * transient RPC error.
 */

import type { Address, PublicClient } from "viem"
import { readDepositSIPAImplementation, readRegistrationSIPAImplementation } from "@obsidion/sdk"

type Read = (
  publicClient: PublicClient,
  sipaFactory: Address,
  rollupVersion: bigint,
) => Promise<Address>

function memoize(read: Read): Read {
  const cache = new Map<string, Promise<Address>>()
  return (publicClient, sipaFactory, rollupVersion) => {
    const key = `${sipaFactory.toLowerCase()}:${rollupVersion}`
    const cached = cache.get(key)
    if (cached) return cached
    const pending = read(publicClient, sipaFactory, rollupVersion)
    pending.catch(() => {
      if (cache.get(key) === pending) cache.delete(key)
    })
    cache.set(key, pending)
    return pending
  }
}

/** `SIPAFactory.depositImplementationFor(rollupVersion)`. */
export const depositSipaImplementation = memoize(readDepositSIPAImplementation as unknown as Read)

/** `SIPAFactory.registrationImplementationFor(rollupVersion)`. */
export const registrationSipaImplementation = memoize(
  readRegistrationSIPAImplementation as unknown as Read,
)
