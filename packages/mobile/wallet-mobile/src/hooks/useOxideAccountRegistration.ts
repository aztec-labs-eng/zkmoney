/**
 * a1 gasless onboarding: register `<tag>.<ensDomain>` on oxide's Registry by
 * deploying the phone's L1 OxideAccount and landing `userSignup` gaslessly through
 * our account-service.
 *
 * Two foreground modes, one deps build:
 *  - sync (mainnet): `runOxideRegistration` blocks until the Registry resolves the name;
 *    failures surface as mapped copy via `resolveOxideRegistrationError`. An interrupted attempt
 *    is resumable on the next try because the flow re-derives the same account from the wallet
 *    secret and picks up via its `readUserAddress` / `409` pre-checks.
 *  - optimistic (ASYNC_ONBOARDING_ENABLED): `startOxideRegistrationSession` returns as soon as
 *    the server takes custody of the op; `useOxideRegistrationResume` (driven by
 *    RegistrationResumeMount) carries the pending record to confirmation.
 *
 * The resume tick splits its dependencies: detection (status/receipt/registry reads) is built
 * with the Keychain LOCKED — read-only client, public RPC, no master secret — and the re-sign
 * half is a lazy provider that touches the secret only when a tick actually reaches that branch.
 */

import { useCallback } from "react"
import { type Hex, type PublicClient, createPublicClient, http } from "viem"
import {
  AccountServiceClient,
  PendingRegistrationStore,
  createOxideL1Reader,
  fetchSignupResolver,
  oxideEnvFromTuple,
  resolveOxideAccountFactory,
  resolveStoredR1Key,
  resumeOxideRegistration,
  runOxideRegistration,
  startOxideRegistrationSession,
  useAccountContext,
  type OxideL1Reader,
  type OxideRegistrationEnv,
  type OxideRegistrationResult,
  type OxideResumeOutcome,
  type OxideSessionResult,
  type OxideSignDeps,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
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
import {
  AccountServiceAttestClient,
  appAttestAssertionProvider,
} from "../platform/accountService/AccountServiceAttestClient"
import { AppAttestStorage } from "../platform/appAttest/AppAttestStorage"
import {
  deviceLocalTagSources,
  resolveLocalRegistrationTag,
} from "../onboarding/resolveLocalRegistrationTag"
import { logger } from "@/utils/logger"

// Bundling is async (the client polls /bundler/receipt), so no single a1 HTTP call
// waits on an L1 receipt — but Pimlico's sponsor call simulates the op and a slow
// L1 RPC can stretch it. Keep generous headroom over the per-request default.
const A1_HTTP_TIMEOUT_MS = 240_000

interface RegistrationAccount {
  getAddress(): { toString(): string }
}

/**
 * The a1 environment plus the L1 reader, from the pinned manifest. Credential-free and
 * secret-free, so the resume tick's detection half can build it with the wallet locked.
 */
async function loadRegistrationEnv(): Promise<{ env: OxideRegistrationEnv; l1: OxideL1Reader }> {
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
  const resolver = await fetchSignupResolver(publicClient, tuple, NETWORK)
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
  return { env, l1: createOxideL1Reader(publicClient) }
}

function buildAccountServiceClient(): AccountServiceClient {
  return new AccountServiceClient(ACCOUNT_SERVICE_URL, {
    timeoutMs: A1_HTTP_TIMEOUT_MS,
    testMode: ACCOUNT_SERVICE_TEST_MODE,
    assertionProvider: appAttestAssertionProvider,
  })
}

function buildAttestClient(accountService: AccountServiceClient): AccountServiceAttestClient {
  return new AccountServiceAttestClient(
    accountService,
    {
      getAccountKeyId: () => AppAttestStorage.get().getAccountKeyId(),
      saveAccountKeyId: (keyId) => AppAttestStorage.get().saveAccountKeyId(keyId),
    },
    { testMode: ACCOUNT_SERVICE_TEST_MODE },
  )
}

export function useOxideAccountRegistration() {
  const { getSecretKey, obsidionAccount } = useAccountContext()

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
      if (!ACCOUNT_SERVICE_URL) throw new Error("a1 onboarding requires ACCOUNT_SERVICE_URL")

      const masterSecret = await getSecretKey()
      if (!masterSecret) throw new Error("a1 onboarding: secret key unavailable")
      const account: RegistrationAccount | undefined = accountOverride ?? obsidionAccount
      const l2Address = account?.getAddress().toString()
      if (!l2Address) throw new Error("a1 onboarding: account address unavailable")

      const { env, l1 } = await loadRegistrationEnv()
      const accountService = buildAccountServiceClient()
      const attest = buildAttestClient(accountService)
      // The stored passkey key, installed as the first r1 key in the same sponsored batch
      // (no ceremony — popup-free). Undefined until a passkey exists; then the account
      // onboards k1-only and control stays with the bootstrap key.
      const r1Key = await resolveStoredR1Key()

      // The stealth scalar is deterministically re-derivable from the wallet secret
      // (deriveStealthKey), so SP-B recovers it without persistence here.
      const deps = {
        tag,
        env,
        masterSecret,
        l2Address: l2Address as Hex,
        accountService,
        attest,
        r1Key,
        l1,
      }
      if (!ASYNC_ONBOARDING_ENABLED) return runOxideRegistration(deps)

      return startOxideRegistrationSession({
        ...deps,
        pendingStore: PendingRegistrationStore.get(),
        // Mobile has no ClaimFPC step tied to this record, so the flag is stamped at creation
        // and a terminal close never retains a stale NameClaim.
        l2SetupComplete: true,
        resolveLocalTag: (nameHash) =>
          resolveLocalRegistrationTag(
            nameHash,
            env.ensDomain,
            deviceLocalTagSources({ tag, l2Address }),
          ),
      })
    },
    [getSecretKey, obsidionAccount],
  )
}

/**
 * One resume tick over the pending record (no-op when none is open). Detection runs on a
 * read-only client and public RPC — no Keychain read, so it works before unlock. `force`
 * (a user-tapped retry) bypasses the backoff gate; the background poller omits it.
 */
export function useOxideRegistrationResume() {
  const { getSecretKey } = useAccountContext()

  // Lazy + account-scoped: only a tick that actually reaches the re-sign branch pays for the
  // Keychain prompt. A locked wallet (or a cancelled prompt) returns null, which leaves the tick
  // pending with zero retry budget consumed. The machine itself verifies the unlocked secret
  // derives the record's account before arming anything.
  const getSignDeps = useCallback(
    async (): Promise<OxideSignDeps | null> => {
      const masterSecret = await getSecretKey().catch(() => null)
      if (!masterSecret) return null
      const accountService = buildAccountServiceClient()
      return { masterSecret, accountService, attest: buildAttestClient(accountService) }
    },
    [getSecretKey],
  )

  return useCallback(
    async (opts: { force?: boolean } = {}): Promise<OxideResumeOutcome> => {
      if (!ACCOUNT_SERVICE_URL) return "idle"
      let current: PendingRegistrationRecord | null
      try {
        current = PendingRegistrationStore.get().current()
      } catch {
        // Store not registered yet (boot ordering) — the next tick picks it up.
        return "idle"
      }
      if (!current) return "idle"
      const record = current
      // Honor a pending backoff before paying for the deps build (manifest fetch + L1 reads) — a
      // background tick during the backoff window must not hit those every 5s. A forced retry skips it.
      if (!opts.force && record.nextAttemptAt !== undefined && Date.now() < record.nextAttemptAt) {
        return "pending"
      }

      const { env, l1 } = await loadRegistrationEnv()
      return resumeOxideRegistration(
        {
          env,
          l1,
          readClient: new AccountServiceClient(ACCOUNT_SERVICE_URL, { readOnly: true }),
          pendingStore: PendingRegistrationStore.get(),
          getSignDeps,
          resolveLocalTag: (nameHash) =>
            resolveLocalRegistrationTag(
              nameHash,
              env.ensDomain,
              deviceLocalTagSources(record),
            ),
        },
        {
          ...opts,
          // Pin the record `deps` were built for; a tick queued behind another must not drive a
          // different registration that became current while it waited.
          expectedRecord: { account: record.account, nameHash: record.nameHash },
        },
      )
    },
    [getSignDeps],
  )
}
