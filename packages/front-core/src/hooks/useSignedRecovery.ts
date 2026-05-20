/**
 * useSignedRecovery — Thin React wrapper around SignedRecoveryService.
 *
 * Mobile, web, or any React caller can invoke `sign(...)` to produce a
 * recovery signature on demand. The hook holds no state of its own;
 * `baseRecoveryPrivateKey` is sourced by the caller (typically from a
 * secure key vault hook in the host app).
 *
 * Pure composition — no on-chain reads. Callers must supply the
 * `expectedNonce` they read from `StealthDeposit.nonce()` themselves.
 */

import { useCallback, useMemo } from "react"

import {
  SignedRecoveryService,
  type SignedRecovery,
  type SignRecoveryForDepositParams,
} from "../core/services/recovery/SignedRecoveryService"

export interface UseSignedRecoveryReturn {
  sign: (params: SignRecoveryForDepositParams) => SignedRecovery
}

export function useSignedRecovery(): UseSignedRecoveryReturn {
  const service = useMemo(() => new SignedRecoveryService(), [])
  const sign = useCallback(
    (params: SignRecoveryForDepositParams) => service.signForDeposit(params),
    [service],
  )
  return { sign }
}
