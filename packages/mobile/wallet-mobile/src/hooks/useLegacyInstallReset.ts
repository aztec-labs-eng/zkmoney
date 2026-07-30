/**
 * Launch-time legacy-install reset (NOT a migration): reconcile this install's
 * local tag state with the oxide Registry once per account. Ships in the same
 * release as the resolution/registration cutover so an upgraded pre-cutover
 * install doesn't keep displaying a gateway-era tag that no longer resolves.
 * Decision logic lives in `src/onboarding/legacyInstallReset.ts`; this hook
 * assembles the collaborators (same seams as the a1 registration hook) and
 * runs in the background — the wallet stays usable throughout.
 */

import { useEffect, useRef } from "react"
import AsyncStorage from "@react-native-async-storage/async-storage"
import { http, createPublicClient, type Address, type Hex, type PublicClient } from "viem"
import { getUser } from "@oxide/l1-contracts"
import {
  AccountServiceClient,
  composeWireNameHash,
  createOxideL1Reader,
  deriveBootstrapKey,
  normalizeTag,
  resolveOxideAccountFactory,
  useAccountContext,
} from "@obsidion/front-core"
import { ContractService } from "@obsidion/sdk"
import { loadOxideManifestTuple } from "../platform/oxide/loadOxideManifestTuple"
import { generate } from "random-words"

import {
  ACCOUNT_SERVICE_TEST_MODE,
  ACCOUNT_SERVICE_URL,
  IS_TEST_ACCOUNT,
  L1_RPC_URL,
  NETWORK,
} from "../config"
import { clearAddressUpdatePending } from "../migration/addressUpdatePending"
import { TARGET_CHAIN } from "../wallet/config"
import { runOxideL2AddressUpdate } from "../platform/oxide/oxideL2AddressUpdate"
import { makeOxideR1UserOpSigner } from "../platform/oxide/oxideR1UserOpSigner"
import { PasskeyAPIMobile } from "../platform/passkey/PasskeyAPIMobile"
import { AccountStorage } from "@obsidion/front-core"
import {
  AccountServiceAttestClient,
  appAttestAssertionProvider,
} from "../platform/accountService/AccountServiceAttestClient"
import { AppAttestStorage } from "../platform/appAttest/AppAttestStorage"
import { claimRandomTag } from "../onboarding/claimRandomTag"
import {
  runLegacyInstallReset,
  type LegacyInstallResetOutcome,
} from "../onboarding/legacyInstallReset"
import { UserProfileStorage } from "../profile/UserProfileStorage"
import { recordCurrentWalletIdentityTag } from "../profile/currentWalletIdentity"
import { recordPasskeyIdentityMapping } from "../platform/passkey/passkeyIdentityMapping"
import { useOxideAccountRegistration } from "./useOxideAccountRegistration"
import { logger } from "@/utils/logger"

// Terminal outcomes are remembered per address so subsequent launches make no
// RPC reads at all; a failed run leaves no marker and retries next launch.
const MARKER_PREFIX = "oxide.legacyInstallReset.v1:"

const ZERO_NAMEHASH = "0x" + "00".repeat(32)

function generateRandomTag(): string {
  return (generate({ exactly: 2, minLength: 4 }) as string[]).join("-")
}

export function useLegacyInstallReset(): void {
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const registerOxideAccount = useOxideAccountRegistration()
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
        const masterSecret = await getSecretKey()
        if (!masterSecret) throw new Error("legacy reset: master secret unavailable")
        const bootstrap = deriveBootstrapKey(masterSecret)
        // Mainnet: the self-deployed factory from the published registry; testnet: the
        // manifest's. Mainnet-side non-zero validation happens inside the resolver.
        const accountFactory = await resolveOxideAccountFactory({
          network: NETWORK,
          tuple,
          getRegistryL1Addresses: () => ContractService.getInstance().getRegistryL1Addresses(),
        })
        const oxideAccount = await l1.predictAccountAddress(
          accountFactory,
          bootstrap.address as Address,
        )

        const profileStorage = UserProfileStorage.get(l2Address)
        await profileStorage.load()
        const localTag = normalizeTag(profileStorage.get().tag ?? "") || null

        const outcome: LegacyInstallResetOutcome = await runLegacyInstallReset({
          readOwnUser: async () => {
            // Same two-viem boundary cast as the other oxide read seams.
            const user = await getUser(
              client as unknown as Parameters<typeof getUser>[0],
              tuple.registry as Address,
              oxideAccount,
            )
            if (!user || String(user.nameHash) === ZERO_NAMEHASH) return null
            return {
              nameHash: String(user.nameHash),
              l2Address: String(user.l2Address),
              rollupVersion: BigInt(user.rollupVersion),
            }
          },
          composeNameHash: (tag) => composeWireNameHash(tag, tuple.ensDomain as string),
          localTag,
          ownL2Address: l2Address,
          currentRollupVersion: BigInt(tuple.rollupVersion as string),
          discardLocalTag: async () => {
            await profileStorage.save({ tag: undefined })
            // The keychain upsert PRESERVES usertag on undefined — an empty
            // string is the clearing write (else the next launch re-hydrates
            // the discarded tag straight back from the identity map).
            await recordPasskeyIdentityMapping({ l2Address, usertag: "" })
          },
          claimFreshTag: async (preferredTag) => {
            const result = await claimRandomTag({
              preferredTag: preferredTag ?? generateRandomTag(),
              register: async (tag) => {
                const outcome = await registerOxideAccount(tag, obsidionAccount)
                if (outcome.status === "registered") return { status: "registered" as const, tag }
                if (outcome.status === "submitted") return { status: "submitted" as const, tag }
                return { status: "taken" as const }
              },
              generateTag: generateRandomTag,
            })
            // The reset marker only distinguishes claimed vs exhausted; an optimistic
            // submission IS a claim (the resume driver confirms it).
            return result.status === "exhausted"
              ? result
              : { status: "registered" as const, tag: result.tag }
          },
          persistTag: async (tag) => {
            await recordCurrentWalletIdentityTag({ l2Address, tag })
            await recordPasskeyIdentityMapping({ l2Address, usertag: tag })
          },
        })

        if (outcome.status === "failed") {
          logger.warn("[LegacyInstallReset] failed; will retry next launch:", outcome.error)
          return
        }
        // The launch-time self-heal is the durable retry engine for the in-flow migration
        // address-update: a stale record means an earlier attempt didn't land. Passkey-only, so a
        // test account (no passkey) can't self-heal — skip it.
        if (outcome.status === "kept" && outcome.stale && IS_TEST_ACCOUNT) {
          logger.log("[LegacyInstallReset] test account — skipping stale-record self-heal")
        } else if (outcome.status === "kept" && outcome.stale) {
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
                // sponsor + bundle are gated; without this the client refuses to construct
                // outside test mode.
                assertionProvider: appAttestAssertionProvider,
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
        logger.log(`[LegacyInstallReset] ${outcome.status}`, "tag" in outcome ? outcome.tag : "")
        await AsyncStorage.setItem(marker, JSON.stringify({ at: Date.now(), ...outcome }))
      } catch (err) {
        logger.warn("[LegacyInstallReset] errored; will retry next launch:", err)
      }
    })()
  }, [obsidionAccount, getSecretKey, registerOxideAccount])
}
