/**
 * Mobile side of tag registration.
 *
 * Registration is deposit-gated (registration-fee.md: registration by deposit): the session needs a
 * registration-SIPA deriver and a sponsored L2 broadcast (`deriveRegistrationSipa` / `broadcast` in
 * `OxideRegistrationDeps`). Neither is wired on mobile yet, so `useOxideAccountRegistration` fails
 * fast with `MobileRegistrationUnsupportedError` instead of driving a session it cannot finish.
 *
 * `useOxideRegistrationResume` still runs the DETECTION half over any pending record: registry +
 * deposit reads on a public client — no Keychain — so an in-flight registration confirms (or closes
 * on a lost name race) without secrets. The re-broadcast branch needs the sign deps this build
 * cannot provide; `getSignDeps` returns null, which the machine treats as "stay pending, consume no
 * retry budget".
 */

import { useCallback } from "react"
import { type Address, type PublicClient, createPublicClient, http } from "viem"
import {
  NO_NAME_PORTAL_RECIPIENT,
  createOxideL1Reader,
  createRegistrationDepositReader,
  fetchSignupResolverOperator,
  oxideEnvFromTuple,
  registrationSipaImplementation,
  resolveOxideAccountFactory,
  resumeOxideRegistration,
  type OxideL1Reader,
  type OxideRegistrationEnv,
  type OxideResumeOutcome,
  type OxideSessionResult,
  type OxideSignDeps,
  type RegistrationDepositReader,
} from "@obsidion/front-core"
import { loadOxideManifestTuple } from "../platform/oxide/loadOxideManifestTuple"

import { ACCOUNT_SERVICE_URL, L1_RPC_URL, NETWORK } from "../config"
import { TARGET_CHAIN } from "../wallet/config"
import { pendingRegistrationStore } from "../onboarding/pendingRegistrationStore"
import {
  deviceLocalTagSources,
  resolveLocalRegistrationTag,
} from "../onboarding/resolveLocalRegistrationTag"
import { logger } from "@/utils/logger"

interface RegistrationAccount {
  getAddress(): { toString(): string }
}

export {
  MobileRegistrationUnsupportedError,
  startMobileRegistration,
} from "../onboarding/mobileRegistrationGate"
import { startMobileRegistration } from "../onboarding/mobileRegistrationGate"

/**
 * The registration environment plus the chain readers, from the pinned manifest. Credential-free
 * and secret-free, so the resume tick's detection half can build it with the wallet locked.
 */
async function loadRegistrationEnv(): Promise<{
  env: OxideRegistrationEnv
  l1: OxideL1Reader
  deposits: RegistrationDepositReader
}> {
  const tuple = await loadOxideManifestTuple()
  const publicClient = createPublicClient({
    chain: TARGET_CHAIN,
    transport: http(L1_RPC_URL),
  }) as PublicClient

  // The operator recorded into `User.resolverOperator` is read from the live Registry
  // (manifest-matched record), never pinned — operators change on oxide
  // deployment rolls, and a stale operator in the user record makes every resolve
  // of the tag revert with `Registry__ResolverNotFound`.
  const resolverOperator = await fetchSignupResolverOperator(publicClient, tuple, NETWORK)
  const accountFactory = resolveOxideAccountFactory({ tuple })
  const env = oxideEnvFromTuple(tuple, {
    resolverOperator,
    l1ChainId: TARGET_CHAIN.id,
    accountFactory,
    // Mobile has no rail gated on the name message.
    namePortalRecipient: NO_NAME_PORTAL_RECIPIENT,
  })
  if (!tuple.sipaFactory || !tuple.pool) {
    throw new Error(
      "oxide manifest lacks sipaFactory / pool — the resume tick's deposit reads need them",
    )
  }
  return {
    env,
    l1: createOxideL1Reader(publicClient),
    deposits: createRegistrationDepositReader({
      publicClient,
      registrationImplementation: await registrationSipaImplementation(
        publicClient,
        tuple.sipaFactory as Address,
        tuple.pool as Address,
      ),
      registry: env.registry,
      portal: tuple.portal as Address,
    }),
  }
}

export function useOxideAccountRegistration() {
  return useCallback(
    async (tag: string, _accountOverride?: RegistrationAccount): Promise<OxideSessionResult> => {
      logger.log("[OxideRegistration] start refused — deposit flow not ported", { tag })
      return startMobileRegistration()
    },
    [],
  )
}

/**
 * One resume tick over the pending record (no-op when none is open). Detection runs on a public
 * client — no Keychain read, so it works before unlock. `force` (a user-tapped retry) bypasses the
 * backoff gate; the background poller omits it.
 */
export function useOxideRegistrationResume() {
  // The re-broadcast branch needs OxideSignDeps (SIPA deriver + sponsored L2 broadcast) this build
  // cannot provide; null keeps the tick pending with zero retry budget consumed.
  const getSignDeps = useCallback(async (): Promise<OxideSignDeps | null> => null, [])

  return useCallback(
    async (opts: { force?: boolean } = {}): Promise<OxideResumeOutcome> => {
      if (!ACCOUNT_SERVICE_URL) return "idle"
      const record = pendingRegistrationStore().current()
      if (!record) return "idle"
      // Honor a pending backoff before paying for the deps build (manifest fetch + L1 reads) — a
      // background tick during the backoff window must not hit those every 5s. A forced retry skips it.
      if (!opts.force && record.nextAttemptAt !== undefined && Date.now() < record.nextAttemptAt) {
        return "pending"
      }

      const { env, l1, deposits } = await loadRegistrationEnv()
      return resumeOxideRegistration(
        {
          env,
          l1,
          deposits,
          pendingStore: pendingRegistrationStore(),
          getSignDeps,
          resolveLocalTag: (nameHash) =>
            resolveLocalRegistrationTag(nameHash, env.ensDomain, deviceLocalTagSources(record)),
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
