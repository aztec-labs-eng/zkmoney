/**
 * useAddressScreening — React seam for gating a user-entered L1 address on
 * Predicate compliance before a withdrawal / bridge flow proceeds.
 *
 * Wire it at the point the recipient is confirmed:
 *
 *   const { assertCompliant } = useAddressScreening()
 *   try {
 *     await assertCompliant(recipient) // throws AddressScreeningBlockedError if blocked
 *   } catch (err) {
 *     if (isAddressScreeningBlockedError(err)) setError(err.message) // the blocked copy
 *   }
 *
 * Disabled (missing `PREDICATE_*` deploy-time config) → every address passes, so
 * this is safe to mount unconditionally.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { PREDICATE_API_KEY, PREDICATE_VERIFICATION_HASH, PREDICATE_CHAIN, PREDICATE_BASE_URL } from "@obsidion/core/constants"
import {
  AddressScreeningService,
  isAddressScreeningBlockedError,
  type AddressScreeningVerdict,
  type ScreeningFailMode,
} from "src/core/services/screening"

export interface UseAddressScreeningOptions {
  /** Override the Predicate config. Defaults to the deploy-time `PREDICATE_*` constants. */
  apiKey?: string
  verificationHash?: string
  chain?: string
  baseUrl?: string
  /** Override the fail policy. Defaults to the service default ("closed"). */
  failMode?: ScreeningFailMode
}

export const useAddressScreening = (options: UseAddressScreeningOptions = {}) => {
  const apiKey = options.apiKey ?? PREDICATE_API_KEY
  const verificationHash = options.verificationHash ?? PREDICATE_VERIFICATION_HASH
  const chain = options.chain ?? PREDICATE_CHAIN
  const baseUrl = options.baseUrl ?? PREDICATE_BASE_URL
  const { failMode } = options

  // One service instance per config — its verdict cache must survive re-renders.
  const service = useMemo(
    () => new AddressScreeningService({ apiKey, verificationHash, chain, baseUrl, failMode }),
    [apiKey, verificationHash, chain, baseUrl, failMode],
  )
  // Guard against setState after unmount during an in-flight screen().
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const [isScreening, setIsScreening] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const screen = useCallback(
    async (address: string): Promise<AddressScreeningVerdict> => {
      setIsScreening(true)
      setError(undefined)
      try {
        return await service.screen(address)
      } finally {
        if (mounted.current) setIsScreening(false)
      }
    },
    [service],
  )

  const assertCompliant = useCallback(
    async (address: string): Promise<void> => {
      try {
        await service.assertCompliant(address)
      } catch (err) {
        if (mounted.current && isAddressScreeningBlockedError(err)) setError(err.message)
        throw err
      }
    },
    [service],
  )

  const reset = useCallback(() => setError(undefined), [])

  return { isEnabled: service.isEnabled(), isScreening, error, screen, assertCompliant, reset }
}
