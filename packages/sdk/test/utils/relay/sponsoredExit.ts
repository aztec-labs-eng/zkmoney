/**
 * What a sponsored exit needs from a test ClaimFPC: a rail that pays for a burn and its release, a
 * user's sponsor on it, and the offer the release request is priced at.
 */
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { keccak256, toBytes } from "viem"
import { generatePrivateKey } from "viem/accounts"

import {
  claimFpcConfigHash,
  type ClaimFpcRailTerms,
  type ParsedClaimFpcConfig,
} from "../../../src/feePaymentMethod/claimFpc/claimFpcConfig.js"
import type { ObsidionWallet } from "../../../src/obsidion/ObsidionWallet.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import { claimBaseFee, readRelayQuote, type RelayQuoteReads } from "../../../src/relay/index.js"
import {
  hasClaimFpcAllowance,
  registerSponsorFpc,
  type ClaimSponsorContext,
} from "../../../src/services/claimFpc/claimSponsor.js"
import type { ReleaseOffer } from "../../../src/services/withdrawal/planWithdrawal.js"
import {
  AZTEC,
  TEST_RAIL_REGISTERED,
  fixtureSponsor,
  getClaimFPCArtifact,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  type ClaimFPCFixture,
} from "../claimFpc/claimFpcFixture.js"

/** What a user spends on the exit rail per day: its batches' fee limits and its releases' max costs. */
export const EXIT_RAIL_ALLOWANCE = 20_000n * AZTEC

/** The config of a ClaimFPC whose one rail relays any L1 call through `relayLedger`. */
const exitFpcConfig = (
  relayLedger: AztecAddress,
  terms: Partial<ClaimFpcRailTerms> = {},
): Promise<ParsedClaimFpcConfig> =>
  makeTestClaimFpcConfig([openRailSpec({ allowance: EXIT_RAIL_ALLOWANCE, ...terms })], {
    relayLedger,
  })

/**
 * Deploys a ClaimFPC that sponsors exits, and bridges it fee juice. Its releases need a relay
 * balance on `relayLedger`, which the caller deposits. `deployer` holds fee juice.
 */
export async function setupExitFpc(
  wallet: ObsidionWalletTest,
  deployer: BaseAccount,
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod,
  relayLedger: AztecAddress,
  terms?: Partial<ClaimFpcRailTerms>,
): Promise<ClaimFPCFixture> {
  return setupClaimFPC(
    wallet,
    deployer,
    sponsoredFeePaymentMethod,
    await exitFpcConfig(relayLedger, terms),
  )
}

/**
 * The ClaimFPC that {@link setupExitFpc} deployed at `fpcAddress`. Undefined where the node holds none
 * there with this checkout's class and config.
 */
export async function exitFpcAt(
  node: Pick<AztecNode, "getContract">,
  fpcAddress: AztecAddress,
  relayLedger: AztecAddress,
): Promise<ClaimFPCFixture | undefined> {
  const [instance, fpcArtifact, { config, rails }] = await Promise.all([
    node.getContract(fpcAddress),
    getClaimFPCArtifact(),
    exitFpcConfig(relayLedger),
  ])
  const [{ id }, configHash] = await Promise.all([
    getContractClassFromArtifact(fpcArtifact),
    claimFpcConfigHash(fpcArtifact, config),
  ])
  return instance?.currentContractClassId.equals(id) && instance.immutablesHash.equals(configHash)
    ? { fpcAddress, fpcArtifact, config, rails }
    : undefined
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
  const sponsor = fixtureSponsor(fpc, TEST_RAIL_REGISTERED)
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
  l1: RelayQuoteReads["l1"] & Parameters<typeof claimBaseFee>[0],
  domain: PortalDomain,
): Promise<ReleaseOffer> {
  const reads = { l1, claimBaseFee: () => claimBaseFee(l1) }
  return { quote: await readRelayQuote(node, reads), domain }
}
