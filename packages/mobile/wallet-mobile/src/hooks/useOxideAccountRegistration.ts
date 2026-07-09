/**
 * a1 gasless onboarding: register `<tag>.<ensDomain>` on oxide's Registry by
 * deploying the phone's L1 OxideAccount and landing `userSignup` gaslessly through
 * our account-service. This is the authoritative onboarding registration — the
 * caller awaits it and blocks completion on the result (failures surface as
 * mapped copy via `resolveOxideRegistrationError`). Returns the registration
 * outcome; an interrupted attempt is resumable on the next try because
 * `runOxideRegistration` re-derives the same account from the wallet secret and
 * picks up via its `readUserAddress` / `409` pre-checks.
 */

import { useCallback } from "react"
import { type Hex, type PublicClient, createPublicClient, http } from "viem"
import { useAccountContext } from "@obsidion/front-core"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"

import {
  ACCOUNT_SERVICE_TEST_MODE,
  ACCOUNT_SERVICE_URL,
  L1_RPC_URL,
  OXIDE_ENV_OVERRIDE,
} from "../config"
import { TARGET_CHAIN } from "../wallet/config"
import { AccountServiceClient } from "../platform/accountService/AccountServiceClient"
import { AccountServiceAttestClient } from "../platform/accountService/AccountServiceAttestClient"
import { AppAttestStorage } from "../platform/appAttest/AppAttestStorage"
import {
  createOxideL1Reader,
  fetchSignupResolver,
  oxideEnvFromTuple,
  resolveStoredR1Key,
} from "../platform/oxide/oxideRegistrationDeps"
import {
  runOxideRegistration,
  type OxideRegistrationResult,
} from "../platform/oxide/oxideRegistration"

// The bootstrap route deploys the OxideAccount and upgrades it to R1 (waiting on
// both receipts server-side) and the paymaster sponsorship window is 180s, so a
// single a1 HTTP call can legitimately take minutes. Size the client timeout
// comfortably above that window so it never fires before the flow can finish.
const A1_HTTP_TIMEOUT_MS = 240_000

interface RegistrationAccount {
  getAddress(): { toString(): string }
}

export function useOxideAccountRegistration() {
  const { getSecretKey, obsidionAccount } = useAccountContext()

  return useCallback(
    async (
      tag: string,
      accountOverride?: RegistrationAccount,
    ): Promise<OxideRegistrationResult> => {
      console.log("[OxideRegistration] start", {
        tag,
        accountServiceUrl: ACCOUNT_SERVICE_URL,
        accountServiceTestMode: ACCOUNT_SERVICE_TEST_MODE,
        manifestUrl: OXIDE_ENV_OVERRIDE.manifestUrl,
        version: OXIDE_ENV_OVERRIDE.version,
      })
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
      const publicClient = createPublicClient({
        chain: TARGET_CHAIN,
        transport: http(L1_RPC_URL),
      }) as PublicClient

      // The resolver recorded into `User.resolver` is read from the live Registry
      // (manifest-matched record), never pinned — resolver owners change on oxide
      // deployment rolls, and a stale owner in the user record makes every resolve
      // of the tag revert with `Registry__ResolverNotFound`.
      const resolver = await fetchSignupResolver(publicClient, tuple)
      const env = oxideEnvFromTuple(tuple, {
        resolver,
        l1ChainId: TARGET_CHAIN.id,
      })
      const accountService = new AccountServiceClient(ACCOUNT_SERVICE_URL, {
        timeoutMs: A1_HTTP_TIMEOUT_MS,
        testMode: ACCOUNT_SERVICE_TEST_MODE,
      })
      const attest = new AccountServiceAttestClient(
        accountService,
        {
          getAccountKeyId: () => AppAttestStorage.get().getAccountKeyId(),
          saveAccountKeyId: (keyId) => AppAttestStorage.get().saveAccountKeyId(keyId),
        },
        { testMode: ACCOUNT_SERVICE_TEST_MODE },
      )
      // The stored passkey key, installed as the first r1 key in the same sponsored batch
      // (no ceremony — popup-free). Undefined until a passkey exists; then the account
      // onboards k1-only and control stays with the bootstrap key.
      const r1Key = await resolveStoredR1Key()

      // The stealth scalar is deterministically re-derivable from the wallet secret
      // (deriveStealthKey), so SP-B recovers it without persistence here.
      return runOxideRegistration({
        tag,
        env,
        masterSecret,
        l2Address: l2Address as Hex,
        accountService,
        attest,
        r1Key,
        l1: createOxideL1Reader(publicClient),
      })
    },
    [getSecretKey, obsidionAccount],
  )
}
