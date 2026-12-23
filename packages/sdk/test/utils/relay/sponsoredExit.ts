/**
 * What a sponsored exit needs from a test ClaimFPC: a rail that relays a burn's release, a user's
 * sponsor on it, and the offer the release request is priced at.
 */
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { keccak256, toBytes, type Address } from "viem"
import { generatePrivateKey } from "viem/accounts"

import {
  OXIDE_WITHDRAW_SELECTOR,
  byAnyEntry,
  relayEntry,
  relayForwarderEntries,
  type ClaimFpcRailTerms,
  type ClaimFpcWhitelistEntry,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionWallet } from "../../../src/obsidion/ObsidionWallet.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { readRelayQuote } from "../../../src/relay/index.js"
import {
  claimSponsorOf,
  hasClaimFpcAllowance,
  registerSponsorFpc,
  type ClaimSponsorContext,
} from "../../../src/services/claimFpc/claimSponsor.js"
import type { ReleaseOffer } from "../../../src/services/withdrawal/planWithdrawal.js"
import {
  AZTEC,
  TEST_RAIL_REGISTERED,
  fixtureRail,
  getClaimFPCArtifact,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  type ClaimFPCFixture,
  type TestClaimFpcConfig,
} from "../claimFpc/claimFpcFixture.js"

/** aztec-relay as an exit's ClaimFPC names it. */
export interface ExitRelay {
  /** The ledger the FPC's relay requests go to. */
  relayLedger: AztecAddress
  /** Each `OxideWithdrawer` a release may target. */
  oxideWithdrawers: readonly Address[]
}

/** What a user spends on the exit rail per day: its batches' fee limits and its releases' max costs. */
export const EXIT_RAIL_ALLOWANCE = 20_000n * AZTEC

/**
 * A rail's policy when its batches exit to L1: any call, the FPC's relay forwarders, and a release
 * through each of `oxideWithdrawers`.
 */
export async function exitRailEntries(
  oxideWithdrawers: readonly Address[],
): Promise<ClaimFpcWhitelistEntry[]> {
  return [
    byAnyEntry(),
    ...(await relayForwarderEntries(await getClaimFPCArtifact())),
    ...oxideWithdrawers.map((withdrawer) =>
      relayEntry(withdrawer, OXIDE_WITHDRAW_SELECTOR, RELAY_GAS_LIMITS.WITHDRAWAL_CAP),
    ),
  ]
}

/** The config of a ClaimFPC whose one rail takes any call and relays a release through `relay`. */
async function exitFpcConfig(
  relay: ExitRelay,
  terms: Partial<ClaimFpcRailTerms> = {},
): Promise<TestClaimFpcConfig> {
  const spec = openRailSpec({ allowance: EXIT_RAIL_ALLOWANCE, ...terms })
  return makeTestClaimFpcConfig(
    [{ ...spec, entries: await exitRailEntries(relay.oxideWithdrawers) }],
    { relayLedger: relay.relayLedger },
  )
}

/**
 * Deploys a ClaimFPC that sponsors exits through `relay`, and bridges it fee juice. Its releases
 * need a relay balance on the ledger, which the caller deposits. `deployer` holds fee juice.
 */
export async function setupExitFpc(
  wallet: ObsidionWalletTest,
  deployer: BaseAccount,
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod,
  relay: ExitRelay,
  terms?: Partial<ClaimFpcRailTerms>,
): Promise<ClaimFPCFixture> {
  return setupClaimFPC(
    wallet,
    deployer,
    sponsoredFeePaymentMethod,
    await exitFpcConfig(relay, terms),
  )
}

/** The fixture of the ClaimFPC that {@link setupExitFpc} deployed at `fpcAddress` for `relay`. */
export async function exitFpcAt(
  fpcAddress: AztecAddress,
  relay: ExitRelay,
  terms?: Partial<ClaimFpcRailTerms>,
): Promise<ClaimFPCFixture> {
  return {
    fpcAddress,
    fpcArtifact: await getClaimFPCArtifact(),
    ...(await exitFpcConfig(relay, terms)),
  }
}

/**
 * `user`'s sponsor on the exit rail of `fpc`. It subscribes `user` in the batch it sponsors while
 * `user` holds no allowance there, and spends that allowance after.
 */
export async function exitSponsor(
  wallet: ObsidionWallet,
  fpc: ClaimFPCFixture,
  user: AztecAddress,
): Promise<ClaimSponsorContext> {
  const sponsor = claimSponsorOf(
    fixtureRail(fpc, TEST_RAIL_REGISTERED),
    fpc.fpcAddress,
    fpc.fpcArtifact,
  )
  await registerSponsorFpc(wallet, sponsor)
  if (await hasClaimFpcAllowance(wallet, fpc.fpcAddress, fpc.fpcArtifact, user, sponsor.railId)) {
    return sponsor
  }
  // A name and a bootstrap key of the user's own: the gate admits each once.
  const { witness } = await makeNameClaimWitness(
    user,
    toBytes(keccak256(toBytes(user.toString()))),
    generatePrivateKey(),
  )
  return { ...sponsor, subscribe: { gate: nameClaimGate(witness) } }
}

/** What a burn offers its release now: the L1 fees and chain time, and its portal's `domain`. */
export async function readExitOffer(
  node: Parameters<typeof readRelayQuote>[0],
  l1: Parameters<typeof readRelayQuote>[1],
  domain: PortalDomain,
): Promise<ReleaseOffer> {
  return { quote: await readRelayQuote(node, l1), domain }
}
