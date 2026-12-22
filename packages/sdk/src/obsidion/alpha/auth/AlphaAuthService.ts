import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { PrfSlot, SignInRoute } from "@obsidion/core/types"
import type { AlphaAuthProvider } from "./AlphaAuthProvider.js"

export type RecoverCandidates = { first?: Fr; second?: Fr }

export type RecoverPasskeyResult = {
  authProvider: AlphaAuthProvider
  credentialId: string
  pubkey: string
  candidates: RecoverCandidates
  preferredSlot: PrfSlot
  hasPersistedSlot: boolean
  candidateSource: "webauthn" | "test"
  expectedAddress?: string
  authenticatorType?: "platform" | "security-key"
  transports?: readonly string[]
  userHandle?: string
  passkeys?: readonly string[]
}

export type RecoveryMetadata = {
  credentialId: string
  l2Address: string
  pubkey: string
  prfSlot?: PrfSlot
  prfAaguid?: string
  isMskRoot: boolean
  backup?: { account: string; envelope: string; pointer?: string }
  passkeySet?: readonly string[]
  authenticatorType?: "platform" | "security-key"
  transports?: readonly string[]
  inferredTransports?: readonly string[]
  feePayer?: Record<string, FeePayerEntry>
}

export type FeePayerEntry = { address: string; passkey: string }

export type CommitSecretInput = {
  secretKey: Fr
  authProvider: AlphaAuthProvider
}

export interface AlphaAuthService {
  getAuthProvider(): Promise<AlphaAuthProvider | undefined>

  getSecretKey(): Promise<Fr | undefined>

  getDerivedKey(domain: string): Promise<Uint8Array>

  createPasskey(
    accountName: string,
    updateStatus?: (status: string) => void,
    opts?: {
      mode?: "combined" | "platform" | "security-key"
      route?: SignInRoute
      signal?: AbortSignal
    },
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string
    secretKey: Fr
    prfSlot?: PrfSlot
    prfAaguid?: string
    authenticatorType?: "platform" | "security-key"
    transports?: readonly string[]
  }>

  recordRecoveryMetadata(meta: RecoveryMetadata): Promise<void>

  commitSecret(input: CommitSecretInput): Promise<void>

  recoverPasskey(credentialId?: string): Promise<RecoverPasskeyResult>

  clear(): void
}
