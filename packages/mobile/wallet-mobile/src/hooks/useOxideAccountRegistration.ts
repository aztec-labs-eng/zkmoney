/**
 * a1 gasless onboarding: register `<tag>.<ensDomain>` on oxide's Registry by
 * deploying the phone's L1 OxideAccount and landing `userSignup` gaslessly through
 * our account-service. Mirrors `useOnboardingTagRegistration`'s shape (a callback
 * over the create-flow account); the caller fires it best-effort so it never blocks
 * onboarding. Gated on the dev oxide env — a1 targets the live-v4 dev.json.
 */

import { useCallback } from "react"
import { type Hex, type PublicClient, createPublicClient, http } from "viem"
import { useAccountContext } from "@obsidion/front-core"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"

import { ACCOUNT_SERVICE_URL, L1_RPC_URL, OXIDE_ENV_OVERRIDE } from "../config"
import { TARGET_CHAIN } from "../wallet/config"
import { AccountServiceClient } from "../platform/accountService/AccountServiceClient"
import { AccountServiceAttestClient } from "../platform/accountService/AccountServiceAttestClient"
import { AppAttestStorage } from "../platform/appAttest/AppAttestStorage"
import { createPasskeyWebAuthnSigner } from "../platform/oxide/passkeyWebAuthnSigner"
import {
  OXIDE_DEV_RESOLVER,
  createOxideL1Reader,
  oxideEnvFromTuple,
} from "../platform/oxide/oxideRegistrationDeps"
import {
  runOxideRegistration,
  type OxideRegistrationResult,
} from "../platform/oxide/oxideRegistration"

interface RegistrationAccount {
  getAddress(): { toString(): string }
}

export function useOxideAccountRegistration() {
  const { getSecretKey, obsidionAccount } = useAccountContext()

  return useCallback(
    async (tag: string, accountOverride?: RegistrationAccount): Promise<OxideRegistrationResult> => {
      if (!OXIDE_ENV_OVERRIDE) {
        throw new Error("a1 onboarding requires the dev oxide env (EXPO_PUBLIC_OXIDE_ENV=dev)")
      }
      if (!ACCOUNT_SERVICE_URL) throw new Error("a1 onboarding requires ACCOUNT_SERVICE_URL")

      const masterSecret = await getSecretKey()
      if (!masterSecret) throw new Error("a1 onboarding: secret key unavailable")
      const account: RegistrationAccount | undefined = accountOverride ?? obsidionAccount
      const l2Address = account?.getAddress().toString()
      if (!l2Address) throw new Error("a1 onboarding: account address unavailable")

      // Resolve the a1 env tuple from the pinned dev manifest (one-shot fetch,
      // same extractor ContractService uses at runtime).
      const manifestResponse = await fetch(OXIDE_ENV_OVERRIDE.manifestUrl)
      if (!manifestResponse.ok) {
        throw new Error(`a1 onboarding: oxide manifest HTTP ${manifestResponse.status}`)
      }
      const { tuple } = extractOxideEnvTuple(
        await manifestResponse.json(),
        OXIDE_ENV_OVERRIDE.version,
      )
      const env = oxideEnvFromTuple(tuple, {
        resolver: OXIDE_DEV_RESOLVER,
        l1ChainId: TARGET_CHAIN.id,
      })

      const publicClient = createPublicClient({
        chain: TARGET_CHAIN,
        transport: http(L1_RPC_URL),
      }) as PublicClient
      const accountService = new AccountServiceClient(ACCOUNT_SERVICE_URL)
      const attest = new AccountServiceAttestClient(accountService, {
        getAccountKeyId: () => AppAttestStorage.get().getAccountKeyId(),
        saveAccountKeyId: (keyId) => AppAttestStorage.get().saveAccountKeyId(keyId),
      })
      const webAuthn = await createPasskeyWebAuthnSigner()

      // The stealth scalar is deterministically re-derivable from the wallet secret
      // (deriveStealthKey), so SP-B recovers it without persistence here.
      return runOxideRegistration({
        tag,
        env,
        masterSecret,
        l2Address: l2Address as Hex,
        accountService,
        attest,
        webAuthn,
        l1: createOxideL1Reader(publicClient),
      })
    },
    [getSecretKey, obsidionAccount],
  )
}
