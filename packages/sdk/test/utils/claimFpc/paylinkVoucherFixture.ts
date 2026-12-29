/**
 * A registered paylink creator on a ClaimFPC of the suite's own. The creator's rail gifts a link its
 * voucher, and the voucher rail pays the link's one batch, an exit to Ethereum included. A suite
 * that registers names also gets the rail of a sign-up.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
  getHardcodedArtifact,
} from "@obsidion/contracts"
import type { PaylinkWindow } from "@obsidion/core/types"
import { OxideAccountFactoryAbi } from "@obsidion/l1-contracts/artifacts.js"
import { erc20Abi, keccak256, toBytes, type Address, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"

import { claimFpcRails } from "../../../src/feePaymentMethod/claimFpc/claimFpcDeployConfig.js"
import {
  buildClaimSubscribePayload,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
  type ClaimFpcRail,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { deriveAccountSecretKey } from "../../../src/obsidion/alpha/account/accountSecretKey.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import type { TxHashCallback } from "../../../src/obsidion/ObsidionWallet.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"
import type { RequestedRelay } from "../../../src/relay/index.js"
import type { PaylinkL1Proof } from "../../../src/services/paylink/claim/paylinkL1Claim.js"
import {
  exitPaylinkWithVoucher,
  paylinkVoucherUses,
} from "../../../src/services/paylink/claim/paylinkVoucher.js"
import { PaylinkService, type PaylinkParams } from "../../../src/services/paylink/PaylinkService.js"
import { TokenService } from "../../../src/services/token/TokenService.js"
import { additionalWallet, getChainTimestamp, waitForPaylinkDepositMined } from "../index.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../oxide/oxideTokenSandbox.js"
import type { RegistrationDeployOpts } from "../tee/oxidePortalHarness.js"
import {
  AZTEC,
  TEST_RAIL_REGISTERED,
  TEST_RAIL_TERMS,
  TEST_RAIL_VOUCHER,
  fixtureRail,
  fixtureSponsor,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  type TestRailSpec,
} from "./claimFpcFixture.js"
import { fundRelayBalance, releasedWithdrawal, runRelease, setupRelease } from "./releaseFixture.js"

/** What a voucher costs its gifter and pays for its one batch: the shipped voucher rail's allowance. */
export const VOUCHER_WORTH = 250n * AZTEC
/** What a suite's relays can draw of the FPC's relay balance, on top of what a sign-up's rail must leave. */
const RELAY_BALANCE = 2_000n * AZTEC

const CREATOR_NAME_HASH = toBytes(keccak256(toBytes("paylink-creator")))

const randomAuthProvider = () =>
  new EcdsaK256AlphaAuthProvider(new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer())

export type PaylinkVoucherFixture = Awaited<ReturnType<typeof setupPaylinkVouchers>>

/** A link's email lock, as `createSponsoredPaylink` takes it. */
type EmailLock = NonNullable<Parameters<PaylinkService["createSponsoredPaylink"]>[0]["email"]>

/** The terms of the L1 contracts that register a name, and the key that signs its claims. */
type Registration = Omit<RegistrationDeployOpts, "domainOwner"> & { domainOwnerKey: Hex }

/** The registry and accounts `sandbox` deployed, as the ClaimFPC's config names them. */
async function deployedIdentity({ oxideStack }: OxideTokenSandbox, domainOwnerKey: Hex) {
  const { nameRegistry, accountFactory } = oxideStack.l1Deployment
  if (!accountFactory) throw new Error("the sandbox deployed no account factory")
  const accountImplementation = await oxideStack.publicClient.readContract({
    address: accountFactory,
    abi: OxideAccountFactoryAbi,
    functionName: "implementation",
  })
  return { nameRegistry, accountFactory, accountImplementation, domainOwnerKey }
}

/** The shipped registration rail: a sign-up publishes its address and requests its sweep. */
function registrationRailSpec({ oxideStack }: OxideTokenSandbox): TestRailSpec {
  const [registration] = claimFpcRails(oxideStack.l1Deployment.registrationSIPAFactory)
  return registration!
}

export async function setupPaylinkVouchers(opts: {
  /** The creator's private balance. */
  funds: bigint
  /** The vouchers the creator's allowance pays for, beside its own batches. */
  vouchers: number
  /** Deploys the L1 contracts that register a name, and gives the FPC a sign-up's rail. */
  registration?: Registration
}) {
  const { registration } = opts
  const sandbox = await setupOxideTokenSandbox({
    initialFundHuman: "1000",
    registration: registration && {
      domainOwner: privateKeyToAccount(registration.domainOwnerKey).address,
      feeBeneficiary: registration.feeBeneficiary,
      registrationMin: registration.registrationMin,
      registrationFee: registration.registrationFee,
    },
  })
  const { wallet, node, tokenContract, teeSigner, contractService } = sandbox
  const tokenAddress = tokenContract.address

  const provider = randomAuthProvider()
  const creator = await wallet.createObsidionAccount(Fr.random(), provider)
  await sandbox.fundPrivateBalance({ amount: opts.funds, recipient: creator.getAddress() })

  const relay = await setupRelease(sandbox)
  const signUpRail = registration && registrationRailSpec(sandbox)
  const identity = registration && (await deployedIdentity(sandbox, registration.domainOwnerKey))
  const fpc = await setupClaimFPC(
    wallet,
    sandbox.accounts[0]!,
    sandbox.sponsoredFeePaymentMethod,
    await makeTestClaimFpcConfig(
      [
        openRailSpec({
          allowance: TEST_RAIL_TERMS.allowance + BigInt(opts.vouchers) * VOUCHER_WORTH,
        }),
        { name: TEST_RAIL_VOUCHER, gate: "none", allowance: VOUCHER_WORTH, refillPeriod: 0n },
        ...(signUpRail ? [signUpRail] : []),
      ],
      { relayLedger: relay.ledger.address, identity },
    ),
  )
  await fundRelayBalance(
    sandbox,
    relay,
    fpc.fpcAddress,
    RELAY_BALANCE + (signUpRail?.minRelayBalance ?? 0n),
  )
  const registeredRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
  const voucherRail = fixtureRail(fpc, TEST_RAIL_VOUCHER)
  const sponsorOn = (rail: ClaimFpcRail) => fixtureSponsor(fpc, rail.name)

  // The creator subscribes with its account call alone.
  const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
  const { witness } = await makeNameClaimWitness(
    creator.getAddress(),
    CREATOR_NAME_HASH,
    generatePrivateKey(),
    identity,
  )
  const authorizeCall = (
    await Contract.at(creator.getAddress(), accountArtifact, wallet).methods.authorize_intents!(
      padIntentHashes([]),
    ).request()
  ).calls[0]!
  await wallet.sendTx(
    await buildClaimSubscribePayload({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: registeredRail.railId,
      user: creator.getAddress(),
      innerCalls: [authorizeCall],
      combinedAuthWitness: await provider.createAuthWit(
        await computeIntentsOnlyAuthWitHash(
          creator.getAddress(),
          { chainId: creator.getChainId(), version: creator.getVersion() },
          [],
        ),
      ),
      gate: nameClaimGate(witness),
    }),
    {
      from: NO_FROM,
      sendMessagesAs: creator.getAddress(),
      additionalScopes: [creator.getAddress()],
    },
  )

  const creatorTokens = await TokenService.create(wallet, creator, tokenAddress, teeSigner)
  const paylinkService = new PaylinkService(
    wallet,
    creator,
    creatorTokens,
    contractService,
    teeSigner,
  )
  const withdrawal = () => releasedWithdrawal(sandbox, relay)

  return {
    sandbox,
    /** aztec-relay, whose relayer releases the burns the FPC's rails request. */
    relay,
    fpc,
    /** The creator's rail. */
    registeredRail,
    voucherRail,
    /** Subscribed on `registeredRail`, with `funds` of the sandbox's token. */
    creator,
    creatorTokens,
    /** The creator's. */
    paylinkService,
    sponsorOn,
    /** The payout of a burn to its recipient, released at the L1 fees of the call. */
    withdrawal,
    /** Steps the relayer until it ran `request` on L1. */
    runRelease: (request: Pick<RequestedRelay, "requestId">) => runRelease(sandbox, relay, request),
    /** What `holder` holds of the sandbox's token on Ethereum. */
    l1Balance: (holder: Address): Promise<bigint> =>
      sandbox.oxideStack.publicClient.readContract({
        address: sandbox.oxideStack.l1Deployment.testToken,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [holder],
      }),

    /** The creator's sponsored create, mined: claimable and refundable for a day unless `window` says otherwise. */
    async createLink(link: {
      amount: bigint
      /** Gifts the link a voucher. */
      voucher?: boolean
      window?: PaylinkWindow
      email?: EmailLock
      masterSecret?: Fr
    }) {
      const until = BigInt((await getChainTimestamp(node)) + 86400)
      const params = await paylinkService.createSponsoredPaylink(
        {
          amount: link.amount,
          token: tokenAddress,
          window: link.window ?? {
            fromClaimable: 0n,
            untilClaimable: until,
            refundableUntil: until,
          },
          masterSecret: link.masterSecret ?? Fr.random(),
          ...(link.email ? { email: link.email } : {}),
          ...(link.voucher ? { voucher: voucherRail } : {}),
        },
        sponsorOn(registeredRail),
      )
      await waitForPaylinkDepositMined(node, params)
      return params
    },

    /** A wallet over a PXE of its own that holds no account: what a recipient without zk.money has. */
    linkHolder: (): Promise<ObsidionWalletTest> =>
      additionalWallet(sandbox, `pxe-holder-${Date.now()}`),

    /** An account `holder` just made, which nothing on chain knows: what a sign-up leaves behind. */
    async freshAccount(holder: ObsidionWalletTest): Promise<{
      account: ObsidionAccount
      tokens: TokenService
      paylinks: PaylinkService
    }> {
      const secret = Fr.random()
      const account = await holder.createObsidionAccount(secret, randomAuthProvider())
      // The shared ContractService registers into the sandbox wallet's PXE, so the holder's is fed here.
      await holder.registerContract(
        await account.getContractInstance(),
        accountArtifact,
        deriveAccountSecretKey(secret),
      )
      await ensureContractRegisteredInPXE(holder.pxe, node, tokenAddress, () =>
        contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken),
      )
      const tokens = await TokenService.create(holder, account, tokenAddress, teeSigner)
      return {
        account,
        tokens,
        paylinks: new PaylinkService(holder, account, tokens, contractService, teeSigner),
      }
    },

    /** The exits the link's voucher still pays for, read from `holder`. */
    voucherUses: (holder: ObsidionWalletTest, params: PaylinkParams): Promise<number> =>
      paylinkVoucherUses(
        { wallet: holder, contractService, sponsor: sponsorOn(voucherRail) },
        params,
      ),

    /** Burns a vouchered link's escrow to `l1Recipient` from `holder`, which holds the link alone. */
    async exitLink(
      holder: ObsidionWalletTest,
      params: PaylinkParams,
      l1Recipient: EthAddress,
      exit: { proverTip?: bigint; zkProof?: PaylinkL1Proof; onTxHash?: TxHashCallback } = {},
    ) {
      return exitPaylinkWithVoucher({
        wallet: holder,
        contractService,
        sponsor: sponsorOn(voucherRail),
        withdrawal: await withdrawal(),
        params,
        tokenAddress,
        signer: teeSigner,
        l1Recipient,
        ...exit,
      })
    },
  }
}
