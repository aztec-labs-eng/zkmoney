/**
 * Shared fixture for the ClaimFPC × OxideToken TEE files. Each file runs in its own worker against
 * the same sandbox, so each stands up its own Oxide token stack and, optionally, a funded user
 * subscribed to an open-rail ClaimFPC of its own.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import type { PlainWithdrawalContext } from "../../../src/index.js"
import {
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
} from "../../../src/feePaymentMethod/index.js"
import {
  linkAnnounceInteraction,
  LinkKind,
  randomLinkKey,
} from "../../../src/services/paylink/link/linkLocator.js"
import type { SpendMetadataResolver } from "../../../src/oxide/index.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { setupOxideTokenSandbox } from "../../utils/oxide/oxideTokenSandbox.js"
import { HARNESS_WITHDRAWAL_FEE } from "../../utils/tee/oxidePortalHarness.js"
import {
  type ClaimFPCFixture,
  classWitnessFor,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
} from "../../utils/claimFpc/claimFpcFixture.js"

export const BOOTSTRAP_PK =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
export const NAME_HASH = toBytes(keccak256(toBytes("grego-tee")))
export const PAYLINK_AMOUNT = 10n ** 18n
export const L1_RECIPIENT = EthAddress.fromString(`0x${"ab".repeat(20)}`)

export type OxideTeeSuite = {
  sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  accountArtifact: ContractArtifact
  paylinkArtifact: ContractArtifact
  emailArtifact: ContractArtifact
  /** Funded and subscribed to `rail`; only files set up with `subscribedUser` have it. */
  user: ObsidionAccount
  userAuthProvider: EcdsaK256AlphaAuthProvider
  userSpendResolver: SpendMetadataResolver
  accountContract: Contract
  accountWitness: ClassWitnessInput
  fpc: ClaimFPCFixture
  rail: ClaimFpcRailPolicy
}

/** Filled by {@link setupOxideTeeSuite}; one per worker process. */
export const s = {} as OxideTeeSuite

export async function setupOxideTeeSuite({
  subscribedUser,
}: {
  subscribedUser: boolean
}): Promise<OxideTeeSuite> {
  s.sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
  s.accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
  s.paylinkArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect)
  s.emailArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkEmail)
  if (subscribedUser) await setupSubscribedUser()
  return s
}

async function setupSubscribedUser() {
  const { wallet, accounts, sponsoredFeePaymentMethod } = s.sandbox
  s.userAuthProvider = new EcdsaK256AlphaAuthProvider(
    new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
  )
  s.user = await wallet.createObsidionAccount(Fr.random(), s.userAuthProvider)
  s.userSpendResolver = await s.user.makeSpendMetadataResolver()
  const userAddr = s.user.getAddress()

  // Fund the user's REAL-token private balance through the bridge rail.
  await s.sandbox.fundPrivateBalance({ amount: PAYLINK_AMOUNT * 10n, recipient: userAddr })

  s.accountContract = Contract.at(userAddr, s.accountArtifact, wallet)
  s.accountWitness = await classWitnessFor(await s.user.getContractInstance())

  // Production-shaped open policy, with room for any one file's sponsored batches.
  s.fpc = await setupClaimFPC(
    wallet,
    accounts[0]!,
    sponsoredFeePaymentMethod,
    await makeTestClaimFpcConfig([openRailSpec({ maxTx: 16 })]),
  )
  s.rail = fixtureRail(s.fpc, TEST_RAIL_REGISTERED)

  // Not recorded: a NameClaim subscribe carrying the account call alone is fixture plumbing (the
  // shipped NameClaim rail admits the SIPA publish alone); the table prices the registration shape.
  const { witness } = await makeNameClaimWitness(userAddr, NAME_HASH, BOOTSTRAP_PK)
  const authorizeCall = (
    await s.accountContract.methods.authorize_intents!(padIntentHashes([])).request()
  ).calls[0]!
  const subscribePayload = await buildClaimSubscribePayload({
    fpcAddress: s.fpc.fpcAddress,
    fpcArtifact: s.fpc.fpcArtifact,
    railId: s.rail.railId,
    policy: s.rail.policy,
    user: userAddr,
    innerCalls: [authorizeCall],
    classWitnesses: [s.accountWitness],
    combinedAuthWitness: await s.userAuthProvider.createAuthWit(
      await intentsAuthWitHash(s.user, []),
    ),
    gate: nameClaimGate(witness),
  })
  await wallet.sendTx(subscribePayload, {
    from: NO_FROM,
    sendMessagesAs: userAddr,
    additionalScopes: [userAddr],
    fee: claimFpcSponsoredFee(s.rail.policy, []),
  })
}

/** The message `authorize_intents` verifies for `account`. */
export const intentsAuthWitHash = (account: ObsidionAccount, intents: Fr[]) =>
  computeIntentsOnlyAuthWitHash(
    account.getAddress(),
    { chainId: account.getChainId(), version: account.getVersion() },
    intents,
  )

/** The short link's announce a create carries, as `createSponsoredPaylink` sends it. Every locator
 * log fills the log, so the payload does not move the gas. */
export const linkAnnounce = async (
  wallet: Parameters<typeof linkAnnounceInteraction>[0],
  contractService: Parameters<typeof linkAnnounceInteraction>[1],
) =>
  linkAnnounceInteraction(
    wallet,
    contractService,
    LinkKind.Paylink,
    randomLinkKey(),
    new TextEncoder().encode("a synthetic paylink locator"),
  )

export const plainWithdrawal = (): PlainWithdrawalContext => ({
  executor: EthAddress.fromString(s.sandbox.oxideStack.l1Deployment.plainWithdrawalExecutor),
  fee: HARNESS_WITHDRAWAL_FEE,
})
