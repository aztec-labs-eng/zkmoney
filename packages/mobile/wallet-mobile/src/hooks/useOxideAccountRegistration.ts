/**
 * a1 gasless onboarding: register `<tag>.<ensDomain>` on oxide's Registry by
 * deploying the phone's L1 OxideAccount and landing `userSignup` gaslessly through
 * our account-service.
 *
 * Two modes share one deps builder:
 *  - async (ASYNC_ONBOARDING_ENABLED): the foreground session signs everything and returns
 *    `submitted` without waiting on any receipt; `useOxideRegistrationResume` (driven by
 *    RegistrationResumeMount) carries the pending record to confirmation.
 *  - sync (production until the driving server ships): `runOxideRegistration` blocks on the
 *    result; failures surface as mapped copy via `resolveOxideRegistrationError`. An interrupted
 *    attempt is resumable on the next try because the flow re-derives the same account from the
 *    wallet secret.
 */

import { useCallback } from "react"
import { type Hex, type PublicClient, createPublicClient, http } from "viem"
import { PendingRegistrationStore, useAccountContext } from "@obsidion/front-core"
import { ContractService } from "@obsidion/sdk"
import { loadOxideManifestTuple } from "../platform/oxide/loadOxideManifestTuple"

import {
  ACCOUNT_SERVICE_TEST_MODE,
  ACCOUNT_SERVICE_URL,
  ASYNC_ONBOARDING_ENABLED,
  L1_RPC_URL,
  NETWORK,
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
  resolveOxideAccountFactory,
  resolveStoredR1Key,
} from "../platform/oxide/oxideRegistrationDeps"
import {
  resumeOxideRegistration,
  runOxideRegistration,
  startOxideRegistrationSession,
  type OxideAsyncRegistrationDeps,
  type OxideRegistrationResult,
  type OxideResumeOutcome,
  type OxideSessionResult,
} from "../platform/oxide/oxideRegistration"
import { logger } from "@/utils/logger"

// The sync path waits on receipts server-side, so a single a1 HTTP call can legitimately take
// minutes; the async path returns fast but shares the client. Keep the generous timeout.
const A1_HTTP_TIMEOUT_MS = 240_000

interface RegistrationAccount {
  getAddress(): { toString(): string }
}

/** Builds the full async-capable deps for one attempt. Shared by register + resume. */
function useOxideRegistrationDepsBuilder() {
  const { getSecretKey, obsidionAccount } = useAccountContext()

  return useCallback(
    async (
      tag: string,
      opts: { accountOverride?: RegistrationAccount; l2AddressOverride?: string } = {},
    ): Promise<OxideAsyncRegistrationDeps> => {
      if (!ACCOUNT_SERVICE_URL) throw new Error("a1 onboarding requires ACCOUNT_SERVICE_URL")

      const masterSecret = await getSecretKey()
      if (!masterSecret) throw new Error("a1 onboarding: secret key unavailable")
      const account: RegistrationAccount | undefined = opts.accountOverride ?? obsidionAccount
      const l2Address = opts.l2AddressOverride ?? account?.getAddress().toString()
      if (!l2Address) throw new Error("a1 onboarding: account address unavailable")

      // Resolve the a1 env tuple from the pinned manifest via the shared loader
      // (mainnet prod gate applied; testnet/sandbox unchanged).
      const tuple = await loadOxideManifestTuple()
      const publicClient = createPublicClient({
        chain: TARGET_CHAIN,
        transport: http(L1_RPC_URL),
      }) as PublicClient

      // The resolver recorded into `User.resolver` is read from the live Registry
      // (manifest-matched record), never pinned — resolver owners change on oxide
      // deployment rolls, and a stale owner in the user record makes every resolve
      // of the tag revert with `Registry__ResolverNotFound`.
      const resolver = await fetchSignupResolver(publicClient, tuple)
      // On mainnet the factory is our self-deployed OxideAccountFactory read from the
      // published registry (prod.json's is zero); on testnet it stays the manifest's.
      const accountFactory = await resolveOxideAccountFactory({
        network: NETWORK,
        tuple,
        getRegistryL1Addresses: () => ContractService.getInstance().getRegistryL1Addresses(),
      })
      const env = oxideEnvFromTuple(tuple, {
        resolver,
        l1ChainId: TARGET_CHAIN.id,
        accountFactory,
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
      return {
        tag,
        env,
        masterSecret,
        l2Address: l2Address as Hex,
        accountService,
        attest,
        r1Key,
        l1: createOxideL1Reader(publicClient),
        pendingStore: PendingRegistrationStore.get(),
      }
    },
    [getSecretKey, obsidionAccount],
  )
}

export function useOxideAccountRegistration() {
  const buildDeps = useOxideRegistrationDepsBuilder()

  return useCallback(
    async (
      tag: string,
      accountOverride?: RegistrationAccount,
    ): Promise<OxideRegistrationResult | OxideSessionResult> => {
      logger.log("[OxideRegistration] start", {
        tag,
        async: ASYNC_ONBOARDING_ENABLED,
        accountServiceUrl: ACCOUNT_SERVICE_URL,
        accountServiceTestMode: ACCOUNT_SERVICE_TEST_MODE,
        manifestUrl: OXIDE_ENV_OVERRIDE.manifestUrl,
        version: OXIDE_ENV_OVERRIDE.version,
      })
      const deps = await buildDeps(tag, { accountOverride })
      return ASYNC_ONBOARDING_ENABLED
        ? startOxideRegistrationSession(deps)
        : runOxideRegistration(deps)
    },
    [buildDeps],
  )
}

/**
 * One resume tick over the pending record (no-op when none is open). The record pins the
 * l2Address so a re-sign reproduces the exact op the grant fingerprinted. `force` (a user-tapped
 * retry) bypasses the backoff gate; the background poller omits it.
 */
export function useOxideRegistrationResume() {
  const buildDeps = useOxideRegistrationDepsBuilder()

  return useCallback(async (opts: { force?: boolean } = {}): Promise<OxideResumeOutcome> => {
    const record = PendingRegistrationStore.get().current()
    if (!record) return "idle"
    // Honor a pending backoff before paying for the deps build (manifest fetch + L1 reads) — a
    // background tick during the backoff window must not hit those every 5s. A forced retry skips it.
    if (!opts.force && record.nextAttemptAt !== undefined && Date.now() < record.nextAttemptAt) {
      return "pending"
    }
    const deps = await buildDeps(record.tag, { l2AddressOverride: record.l2Address })
    // Pin the record `deps` were built for; a resume queued behind another must not drive a
    // different registration that became current while it waited (stale masterSecret/l2Address).
    return resumeOxideRegistration(deps, {
      ...opts,
      expectedRecord: { account: record.account, nameHash: record.nameHash },
    })
  }, [buildDeps])
}
