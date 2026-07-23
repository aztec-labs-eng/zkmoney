/**
 * Launch-time own-record reconciliation: once per account, read this wallet's own
 * Registry record (shared TTL-cached read) and, when it matches the local tag but
 * names a stale l2Address/rollup, land the gasless `updateUserL2Address`
 * self-heal. Decision logic lives in `src/onboarding/legacyInstallReset.ts`; this
 * hook assembles the collaborators and runs in the background — the wallet stays
 * usable throughout. Non-destructive by design: no branch mutates local tag state
 * or claims on-chain names, and a frozen-rollup record whose migration hasn't
 * completed is left untouched for the migration flow.
 */

import { useEffect, useRef } from "react"
import AsyncStorage from "@react-native-async-storage/async-storage"
import { http, createPublicClient, type Address, type Hex, type PublicClient } from "viem"
import { composeWireNameHash, normalizeTag, useAccountContext } from "@obsidion/front-core"
import { loadOxideManifestTuple } from "../platform/oxide/loadOxideManifestTuple"

import {
  ACCOUNT_SERVICE_TEST_MODE,
  ACCOUNT_SERVICE_URL,
  IS_TEST_ACCOUNT,
  L1_RPC_URL,
  NETWORK,
} from "../config"
import { clearAddressUpdatePending } from "../migration/addressUpdatePending"
import { isMigrationCompleted } from "../migration/migrationCompleted"
import { TARGET_CHAIN } from "../wallet/config"
import { createOxideL1Reader } from "../platform/oxide/oxideRegistrationDeps"
import { readOwnRegistryUser } from "../platform/oxide/ownRegistryRecord"
import { runOxideL2AddressUpdate } from "../platform/oxide/oxideL2AddressUpdate"
import { makeOxideR1UserOpSigner } from "../platform/oxide/oxideR1UserOpSigner"
import { PasskeyAPIMobile } from "../platform/passkey/PasskeyAPIMobile"
import { AccountStorage } from "@obsidion/front-core"
import { AccountServiceClient } from "../platform/accountService/AccountServiceClient"
import { AccountServiceAttestClient } from "../platform/accountService/AccountServiceAttestClient"
import { AppAttestStorage } from "../platform/appAttest/AppAttestStorage"
import {
  isTerminalResetOutcome,
  runLegacyInstallReset,
  type LegacyInstallResetOutcome,
} from "../onboarding/legacyInstallReset"
import { UserProfileStorage } from "../profile/UserProfileStorage"
import { logger } from "@/utils/logger"

// Terminal (`kept`) outcomes are remembered per address so subsequent launches make
// no RPC reads; noop/deferred/failed leave no marker and are re-evaluated next
// launch off the shared TTL-cached read (a later tag re-entry or completed
// migration must be able to reach the self-heal). v2: v1 markers could record the
// retired destructive outcomes and must not gate the slimmed reset.
const MARKER_PREFIX = "oxide.legacyInstallReset.v2:"

export function useLegacyInstallReset(): void {
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const startedForRef = useRef<string | null>(null)

  useEffect(() => {
    if (!obsidionAccount) return
    const l2Address = obsidionAccount.getAddress().toString().toLowerCase()
    if (startedForRef.current === l2Address) return
    startedForRef.current = l2Address

    void (async () => {
      try {
        const marker = `${MARKER_PREFIX}${l2Address}`
        if (await AsyncStorage.getItem(marker)) return

        const tuple = await loadOxideManifestTuple()
        if (!tuple.registry || !tuple.ensDomain) {
          throw new Error("legacy reset: oxide manifest lacks registry/ensDomain")
        }
        if (!/^\d+$/.test(tuple.rollupVersion ?? "")) {
          throw new Error("legacy reset: oxide manifest rollupVersion missing/non-numeric")
        }

        const client = createPublicClient({
          chain: TARGET_CHAIN,
          transport: http(L1_RPC_URL),
        }) as PublicClient
        const l1 = createOxideL1Reader(client)
        const { account: oxideAccount, user: ownUser } = await readOwnRegistryUser({
          network: NETWORK,
          tuple,
          client,
          getSecretKey,
        })

        const profileStorage = UserProfileStorage.get(l2Address)
        await profileStorage.load()
        const localTag = normalizeTag(profileStorage.get().tag ?? "") || null

        const outcome: LegacyInstallResetOutcome = await runLegacyInstallReset({
          readOwnUser: async () => ownUser,
          composeNameHash: (tag) => composeWireNameHash(tag, tuple.ensDomain as string),
          localTag,
          ownL2Address: l2Address,
          currentRollupVersion: BigInt(tuple.rollupVersion as string),
          isMigrationCompletedFor: (version) => isMigrationCompleted(Number(version), l2Address),
        })

        if (!isTerminalResetOutcome(outcome)) {
          if (outcome.status === "failed") {
            logger.warn("[LegacyInstallReset] failed; will retry next launch:", outcome.error)
          } else {
            logger.log(`[LegacyInstallReset] ${outcome.status} — no writes, re-evaluated next launch`)
          }
          return
        }
        // The launch-time self-heal is the durable retry engine for the in-flow migration
        // address-update: a stale record means an earlier attempt didn't land. Passkey-only, so a
        // test account (no passkey) can't self-heal — skip it. (A passkey-less kept+stale account
        // terminal-marks unhealed below — that forfeits the frozen+completed retry-engine case too,
        // not just canonical drift; real onboarding always creates a passkey.)
        if (outcome.stale && IS_TEST_ACCOUNT) {
          logger.log("[LegacyInstallReset] test account — skipping stale-record self-heal")
        } else if (outcome.stale) {
          // Land a gasless, r1(passkey)-signed updateUserL2Address so the resolver record names the
          // current generation's rollup version + L2 address. Non-fatal — a failure leaves no
          // terminal marker and retries next launch. Signing prompts the passkey.
          const webauthnData = await AccountStorage.get().getWebAuthnDataForCurrentAccount()
          if (!webauthnData) {
            logger.warn(
              "[LegacyInstallReset] no passkey on the current account — cannot self-heal",
            )
          } else {
            try {
              if (!ACCOUNT_SERVICE_URL)
                throw new Error("stale self-heal requires ACCOUNT_SERVICE_URL")
              if (!tuple.entryPoint) throw new Error("oxide manifest lacks entryPoint")
              const accountService = new AccountServiceClient(ACCOUNT_SERVICE_URL, {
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
              await runOxideL2AddressUpdate({
                registry: tuple.registry as Address,
                entryPoint: tuple.entryPoint as Address,
                oxideAccount,
                l2Address: l2Address as Hex,
                rollupVersion: BigInt(tuple.rollupVersion as string),
                signUserOpHash: makeOxideR1UserOpSigner({
                  passkey: new PasskeyAPIMobile(),
                  credentialId: webauthnData.credentialId,
                  pubkey: webauthnData.pubkey,
                  getAuthKeys: () => l1.getAuthKeys(oxideAccount),
                }),
                accountService,
                attest,
                l1,
              })
              await clearAddressUpdatePending(l2Address)
              logger.log("[LegacyInstallReset] stale record self-healed via updateUserL2Address")
            } catch (updateErr) {
              logger.warn(
                "[LegacyInstallReset] stale-record self-heal failed; will retry next launch:",
                updateErr,
              )
              return
            }
          }
        }
        logger.log(`[LegacyInstallReset] ${outcome.status}`, outcome.tag)
        await AsyncStorage.setItem(marker, JSON.stringify({ at: Date.now(), ...outcome }))
      } catch (err) {
        logger.warn("[LegacyInstallReset] errored; will retry next launch:", err)
      }
    })()
  }, [obsidionAccount, getSecretKey])
}
