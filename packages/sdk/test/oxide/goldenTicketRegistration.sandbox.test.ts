/**
 * The golden ticket end to end. A paylink's recipient with no account proves the link to the
 * account-service and gets the reduced schedule. The claim spends the link's voucher, and its batch
 * also burns the registration's cost to the registration's deposit address and publishes it. A
 * relayer releases the burn. The account-service then gives a receipt for the funded address's sweep,
 * which buys the batch that requests it, and the sweep registers the name and bridges the remainder
 * back. The proof, the service, the relayer and the L1 contracts are the real ones.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Barretenberg, UltraHonkBackend } from "@aztec-foundation/bb.js"
import { Noir, type CompiledCircuit } from "@aztec-foundation/noir-noir_js"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import { DEFAULT_CONTRACTS, type ContractName } from "@obsidion/contracts"
import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  L1_CHAIN_ID,
  REGISTRATION_SWEEP_FEE,
  goldenTicketQuote,
} from "@obsidion/core/constants"
import type { DepositReceiptResponse, NameClaimResponse } from "@obsidion/core/types"
import {
  accountPersonalSignHash,
  getAuthKeys,
  predictAccountAddressLocally,
} from "@obsidion/l1-contracts/account.js"
import { CANONICAL_ENTRY_POINT_V08, getUserOpHash } from "@obsidion/l1-contracts/entrypoint.js"
import {
  encodeRegistrationIntentData,
  encodeRegistrationProofs,
  encodeRegistrationRecord,
} from "@obsidion/l1-contracts/intent.js"
import { readUserAddress } from "@obsidion/l1-contracts/name_registry.js"
import { buildR1InstallUserOp } from "@obsidion/l1-contracts/r1_install.js"
import { predictSIPA } from "@obsidion/l1-contracts/sipa_factory.js"
import {
  encodeAbiParameters,
  keccak256,
  size,
  toBytes,
  toHex,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"

import {
  DOMAIN_SIGN_PREIMAGE,
  GOLDEN_TICKET_PREIMAGE,
} from "../../../backend/account-service/src/services/domain/router.js"
import type { AccountServiceConfig } from "../../../backend/account-service/src/config.js"
import {
  SipaSelfResolver,
  buildSipaEvent,
  buildSponsoredRelays,
  epochDay,
  planSipaSweeps,
  registrationGasLimit,
} from "../../src/index.js"
import {
  buildClaimSubscribePayload,
  nameClaimNonce,
  type ClaimFpcRail,
} from "../../src/feePaymentMethod/index.js"
import type { TxHashCallback } from "../../src/obsidion/ObsidionWallet.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { deployCanonicalEntryPoint } from "../../src/sandbox/entryPoint.js"
import { noticeboardPostInteractions } from "../../src/services/noticeboard/noticeboard.js"
import {
  buildGoldenTicketWitness,
  type GoldenTicketWitness,
} from "../../src/services/paylink/goldenTicket.js"
import {
  decodePaylinkInline,
  encodePaylinkInline,
} from "../../src/services/paylink/link/paylinkInlineCodec.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import {
  startAccountService,
  type AccountServiceFixture,
} from "../utils/claimFpc/accountServiceFixture.js"
import {
  TEST_RAIL_REGISTRATION_SWEEP,
  depositReceiptGate,
  fixtureRail,
} from "../utils/claimFpc/claimFpcFixture.js"
import {
  setupPaylinkVouchers,
  type PaylinkVoucherFixture,
} from "../utils/claimFpc/paylinkVoucherFixture.js"
import { signUpRecoveryEntries } from "../utils/claimFpc/signUpRecoveryEntries.js"
import { L1_RPC_URL, SANDBOX_URL, TIMEOUT } from "../utils/constants.js"
import { getChainTimestamp } from "../utils/index.js"
import { readDepositMessageKey, readSweepEvents } from "../utils/oxide/sipaSweeps.js"
import { relayReceiptOf } from "../utils/relay/relayFixture.js"
import { HARNESS_FEE_BENEFICIARY, HARNESS_WITHDRAWAL_FEE } from "../utils/tee/oxidePortalHarness.js"
import { SoftwareWebauthnKey } from "../utils/wallet/softwareWebauthn.js"
import { r1Key } from "../utils/wallet/userOpSignature.js"

const PAYLINK_AMOUNT = 10n * 10n ** 18n
/** What a link must hold to buy a ticket. */
const TICKET_THRESHOLD = PAYLINK_AMOUNT / 2n
/** What a registration costs without a ticket. */
const STANDARD_SCHEDULE = {
  registrationMin: 5n * 10n ** 18n,
  registrationFee: 10n * 10n ** 18n,
}
const CIRCUIT_PATH = resolve(
  __dirname,
  "../../../contracts/src/artifacts/target/golden_ticket/golden_ticket.json",
)

const domainOwnerKey = generatePrivateKey()
const domainOwner = privateKeyToAccount(domainOwnerKey).address
/** The forwarding table's beneficiary: not the fee jar, so a sweep shows which one it pays. */
const feeBeneficiary = privateKeyToAccount(generatePrivateKey()).address

/** What a send reports of its tx. */
type SentTx = Parameters<TxHashCallback>[1]

/** The ticket's proof, as the account-service takes it. */
async function proveTicket({ inputs }: GoldenTicketWitness): Promise<Hex> {
  const circuit = JSON.parse(readFileSync(CIRCUIT_PATH, "utf-8")) as CompiledCircuit
  const { witness } = await new Noir(circuit).execute(inputs as never)
  const api = await Barretenberg.new({})
  try {
    return toHex((await new UltraHonkBackend(circuit.bytecode, api).generateProof(witness)).proof)
  } finally {
    await api.destroy()
  }
}

describe("golden ticket: a paylink registers its recipient's name (e2e)", () => {
  let v: PaylinkVoucherFixture
  /** The rail that pays for the request of a sign-up's sweep. */
  let sweepRail: ClaimFpcRail
  let service: AccountServiceFixture | undefined
  let holder: ObsidionWalletTest | undefined

  /** The service of this stack: its domain owner, token and paylink classes. */
  async function serviceConfig(): Promise<AccountServiceConfig> {
    const { contractService, tokenContract, oxideStack } = v.sandbox
    const { nameRegistry, registrationController, accountFactory, registrationSIPAFactory } =
      oxideStack.l1Deployment
    const classId = async (name: ContractName) => {
      const artifact = await contractService.getArtifactForContract(name)
      return (await getContractClassFromArtifact(artifact)).id.toString() as Hex
    }
    return {
      port: 0,
      enabledServices: ["domain"],
      IS_TEST_MODE: false,
      freeze: false,
      chainId: BigInt(L1_CHAIN_ID.LOCAL),
      registry: nameRegistry,
      registrationController,
      accountFactory,
      registrationSIPAFactory,
      domainOwnerPrivateKey: domainOwnerKey,
      domainValidityWindowSeconds: 86_400,
      reservationLeaseSeconds: 120,
      reservationHoldSeconds: 1_296_000,
      maxClaimAttempts: 5,
      ...STANDARD_SCHEDULE,
      registrationSweepFee: REGISTRATION_SWEEP_FEE,
      earnedFee: REGISTRATION_SWEEP_FEE,
      earnedMin: 44n * 10n ** 17n,
      earnedTagMax: 100,
      depositReceiptLimit: 20,
      depositReceiptHoldSeconds: 172_800,
      ticketFee: REGISTRATION_SWEEP_FEE,
      ticketMin: 0n,
      rateLimitPepper: "golden-ticket-e2e",
      trustedProxyToken: "",
      l1RpcUrl: L1_RPC_URL,
      l1RpcSource: "env",
      acceptedCredentials: ["bootstrap-key"],
      goldenTicket: {
        threshold: TICKET_THRESHOLD,
        token: tokenContract.address.toString() as Hex,
        classIds: [
          await classId(DEFAULT_CONTRACTS.paylinkDirect),
          await classId(DEFAULT_CONTRACTS.paylinkEmail),
        ],
        nodeUrl: SANDBOX_URL,
        rootWindowBlocks: 200,
        paused: false,
      },
    }
  }

  /** The deposit address of `owner`'s registration, which commits to the signed `fee`. */
  async function registrationSipa(user: AztecAddress, owner: Address, nameHash: Hex, fee: bigint) {
    const { node, rollupVersion, oxideStack } = v.sandbox
    const resolver = new SipaSelfResolver({
      stealthScalar: Fr.random().toBigInt(),
      selfSipaKey: Fr.random(),
    })
    const day = epochDay(await getChainTimestamp(node))
    const resolution = await resolver.resolve(user, day, 7, EthAddress.fromString(owner))
    const record = {
      l2Address: user.toString() as Hex,
      rollupVersion,
      publicKey: resolver.userPublicKey,
      resolverOperator: domainOwner,
    }
    const intentData = encodeRegistrationIntentData({
      owner,
      nameHash,
      record,
      fee,
      recipientCommitment: resolution.recipientHash.toString() as Hex,
      namePortalRecipient: toHex(v.fpc.fpcAddress.toBuffer(), { size: 32 }),
    })
    const deployArgs = {
      intentHash: keccak256(intentData),
      recoveryCommitment: resolution.recoveryCommitment.toString() as Hex,
      resweepable: false,
    }
    return {
      address: await predictSIPA(
        oxideStack.publicClient,
        oxideStack.l1Deployment.registrationSIPAFactory,
        deployArgs,
      ),
      deployArgs,
      intentData,
      recordData: encodeRegistrationRecord(owner, nameHash, record),
      messageSecret: resolution.messageSecret,
    }
  }

  /** What `bootstrap` signs for the sweep of `sipa`: `owner`'s consent and `keys`' install. */
  async function sweepSignatures(
    bootstrap: PrivateKeyAccount,
    owner: Address,
    sipa: { address: Address; recordData: Hex },
    keys: Parameters<typeof buildR1InstallUserOp>[2],
  ) {
    const { publicClient, l1Deployment } = v.sandbox.oxideStack
    const consent = keccak256(
      encodeAbiParameters(
        [{ type: "bytes" }, { type: "uint256" }, { type: "address" }, { type: "address" }],
        [
          sipa.recordData,
          BigInt(L1_CHAIN_ID.LOCAL),
          l1Deployment.accountMetadataRegistry,
          sipa.address,
        ],
      ),
    )
    return {
      consentSig: await bootstrap.sign({
        hash: accountPersonalSignHash(owner, L1_CHAIN_ID.LOCAL, consent),
      }),
      r1Install: {
        keys,
        signature: await bootstrap.sign({
          hash: await getUserOpHash(
            publicClient,
            CANONICAL_ENTRY_POINT_V08,
            buildR1InstallUserOp(owner, 0n, keys),
          ),
        }),
      },
    }
  }

  beforeAll(async () => {
    v = await setupPaylinkVouchers({
      funds: PAYLINK_AMOUNT * 10n,
      vouchers: 1,
      registration: { domainOwnerKey, feeBeneficiary, ...STANDARD_SCHEDULE },
    })
    sweepRail = fixtureRail(v.fpc, TEST_RAIL_REGISTRATION_SWEEP)
    const { publicClient, relayerWallet } = v.sandbox.oxideStack
    await deployCanonicalEntryPoint(relayerWallet, publicClient)
    service = await startAccountService(await serviceConfig())
  }, TIMEOUT * 4)

  afterAll(async () => {
    try {
      await holder?.stop()
    } finally {
      await service?.stop()
    }
  })

  it(
    "ticket → reduced terms → voucher claim burns the cost to the address → release → receipt → sweep",
    async () => {
      const { sandbox, relay, fpc, voucherRail } = v
      const { node, contractService, tokenContract } = sandbox
      const { publicClient, l1Deployment } = sandbox.oxideStack

      // 1. The creator makes a link with a voucher, above the ticket threshold.
      const created = await v.createLink({
        amount: PAYLINK_AMOUNT,
        voucher: true,
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt((await getChainTimestamp(node)) + 86_400),
          refundableUntil: 0n,
        },
      })
      const params = decodePaylinkInline(encodePaylinkInline(created))

      // 2. The recipient: a fresh PXE, a fresh bootstrap key, an account nothing on chain knows.
      holder = await v.linkHolder()
      const { account, tokens, paylinks } = await v.freshAccount(holder)
      const user = account.getAddress()
      const bootstrap = privateKeyToAccount(generatePrivateKey())
      const subject = bootstrap.address.toLowerCase()
      const owner = predictAccountAddressLocally(l1Deployment.accountFactory!, bootstrap.address)

      // 3. The ticket: prove the link, redeem it, then claim the name and read reduced terms back.
      const ticket = await buildGoldenTicketWitness({ wallet: holder, contractService }, params, {
        threshold: TICKET_THRESHOLD,
        owner: EthAddress.fromString(bootstrap.address),
      })
      const nullifier = ticket.nullifier.toString()
      const redeemed = await service!.post(
        "/domain/golden-ticket",
        {
          keyId: subject,
          proof: await proveTicket(ticket),
          root: ticket.publicInputs.root.toString(),
          blockNumber: ticket.publicInputs.blockNumber,
          owner: subject,
          nullifier,
        },
        { signer: bootstrap, preimage: GOLDEN_TICKET_PREIMAGE(nullifier, subject) },
      )
      expect(redeemed).toEqual({ status: 200, json: { status: "created" } })

      // The claim's nonce names the account, which is how the FPC's gates admit it.
      const nameHash = keccak256(toBytes(`golden-${Date.now()}`))
      const r = Fr.random()
      const nonce = toHex(await nameClaimNonce(user, r))
      const signed = await service!.post(
        "/domain/sign",
        { keyId: subject, nameHash, userAddress: owner, nonce },
        { signer: bootstrap, preimage: DOMAIN_SIGN_PREIMAGE(nameHash, owner, nonce) },
      )
      expect(signed.status).toBe(200)
      const claim = signed.json as NameClaimResponse
      expect(BigInt(claim.nonce)).toBe(BigInt(nonce))
      const terms = claim.terms!
      expect(terms).toMatchObject({
        fee: REGISTRATION_SWEEP_FEE.toString(),
        minDeposit: "0",
        reduced: true,
        ticket: true,
      })
      const fee = BigInt(terms.fee)
      const domainAuth = {
        nonce: BigInt(claim.nonce),
        deadline: BigInt(claim.deadline),
        signature: claim.signature,
      }

      // 4. One voucher batch claims the link, burns the registration's cost to its deposit address,
      //    and publishes that address beside the sign-up's recovery entries.
      const quote = goldenTicketQuote(
        { fee, min: BigInt(terms.minDeposit) },
        {
          withdrawalFee: HARNESS_WITHDRAWAL_FEE,
          // The shipped voucher rail takes no latency tip, so a ticket's burn pays for none.
          proverTip: 0n,
          bridgeRemainder: GOLDEN_TICKET_BRIDGE_REMAINDER,
        },
      )
      expect(quote.sipaTarget).toBe(REGISTRATION_SWEEP_FEE + GOLDEN_TICKET_BRIDGE_REMAINDER)
      expect(quote.returned).toBe(GOLDEN_TICKET_BRIDGE_REMAINDER)

      const sipa = await registrationSipa(user, owner, nameHash, fee)
      const event = buildSipaEvent(tokenContract, {
        recipient: user,
        sharedSecretSalt: sipa.messageSecret,
        resweepable: sipa.deployArgs.resweepable,
        intentHash: sipa.deployArgs.intentHash,
      })
      const recovery = await noticeboardPostInteractions(
        holder,
        contractService,
        await signUpRecoveryEntries(),
      )
      const sent: SentTx[] = []
      await paylinks.claimSponsoredPaylink(params, v.sponsorOn(voucherRail), {
        voucher: {
          railId: voucherRail.railId,
          withdraw: {
            l1Recipient: EthAddress.fromString(sipa.address),
            amount: quote.burn,
            proverTip: 0n,
            withdrawal: await v.withdrawal(),
          },
        },
        broadcasts: [event, ...recovery],
        onTxHash: (_hash, tx) => {
          sent.push(tx)
          return Promise.resolve()
        },
      })
      expect(await tokens.getBalance()).toBe(PAYLINK_AMOUNT - quote.burn)

      // 5. The sweep of the address, which the account-service gives no receipt for while it is empty.
      const keys = [
        {
          key: r1Key(new SoftwareWebauthnKey()),
          metadata: toHex("golden-ticket-e2e-credential"),
        },
      ]
      const plan = planSipaSweeps({
        sipa: sipa.address,
        deployed: false,
        deployAndSweep: true,
        sipaFactory: l1Deployment.registrationSIPAFactory,
        deployArgs: sipa.deployArgs,
        intentData: sipa.intentData,
        proofs: encodeRegistrationProofs({
          ...(await sweepSignatures(bootstrap, owner, sipa, keys)),
          bootstrap: bootstrap.address,
          domainAuth,
          signedTerms: {
            fee,
            minDeposit: BigInt(terms.minDeposit),
            nonce: BigInt(terms.nonce),
            deadline: BigInt(terms.deadline),
            signature: terms.signature,
          },
        }),
        feeJar: HARNESS_FEE_BENEFICIARY,
        tokens: [l1Deployment.testToken],
        gasLimit: ({ token }) =>
          registrationGasLimit({
            chainId: BigInt(L1_CHAIN_ID.LOCAL),
            token,
            keyMetadataBytes: keys.map(({ metadata }) => size(metadata)),
          }),
        maxRelays: 1,
      })
      const askReceipt = () =>
        service!.post("/domain/deposit-receipt", { sweep: plan.relays[0]!.call.data })
      expect(await askReceipt()).toMatchObject({ status: 409, json: { reason: "sweep_reverts" } })

      // 6. The relayer runs the release the burn requested: the fee jar takes the withdrawal fee,
      //    and the address holds exactly its target.
      expect(sent[0]!.relays).toHaveLength(1)
      const jarBeforeRelease = await v.l1Balance(HARNESS_FEE_BENEFICIARY)
      await v.runRelease(sent[0]!.relays![0]!)
      expect(await v.l1Balance(sipa.address)).toBe(quote.sipaTarget)
      expect((await v.l1Balance(HARNESS_FEE_BENEFICIARY)) - jarBeforeRelease).toBe(
        HARNESS_WITHDRAWAL_FEE,
      )

      // 7. The funded address's own batch: its event and the request for its sweep, which the receipt
      //    for that sweep buys.
      const answered = await askReceipt()
      expect(answered.status).toBe(200)
      const depositReceipt = answered.json as DepositReceiptResponse
      const sponsor = v.sponsorOn(sweepRail)
      const sweep = await buildSponsoredRelays(holder, relay.l1, sponsor, plan.relays)
      expect(sweep.requests).toHaveLength(1)
      const sweepRequest = sweep.requests[0]!
      await holder.sendTx(
        await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: sweepRail.railId,
          user,
          innerCalls: [(await event.request()).calls[0]!, ...sweep.calls],
          charge: sweep.charge,
          gate: depositReceiptGate({
            r,
            validUntil: BigInt(depositReceipt.validUntil),
            receiptSig: toBytes(depositReceipt.signature).slice(0, 64),
          }),
        }),
        { from: NO_FROM, sendMessagesAs: user, additionalScopes: [user] },
      )

      // 8. The relayer runs the sweep: it deploys the address, registers the name on the account
      //    and installs its key.
      expect(await publicClient.getCode({ address: sipa.address })).toBeUndefined()
      const jarBeforeSweep = await v.l1Balance(HARNESS_FEE_BENEFICIARY)
      await v.runRelease(sweepRequest)
      const receipt = await relayReceiptOf(relay, sweepRequest.requestId)
      expect(receipt?.relayer).toBe(relay.relayerAddress)
      expect(await publicClient.getCode({ address: sipa.address })).toBeTruthy()
      expect(await readUserAddress(publicClient, l1Deployment.nameRegistry, nameHash)).toBe(owner)
      expect(await getAuthKeys(publicClient, owner)).toEqual(keys)

      // The signed fee reaches the table's beneficiary whole. The fee jar, which the request names
      // for a sweep tip, gets nothing: a registration's row has none.
      expect(await v.l1Balance(feeBeneficiary)).toBe(fee)
      expect(await v.l1Balance(HARNESS_FEE_BENEFICIARY)).toBe(jarBeforeSweep)
      expect(await v.l1Balance(sipa.address)).toBe(0n)

      // 9. What the sweep sent back is the target less the fee, and it is a claimable L2 deposit:
      //    the recipient ends with the link less the burn plus that return.
      const sweeps = await readSweepEvents(publicClient, sipa.address)
      expect(sweeps).toHaveLength(1)
      const { index, amount, txHash } = sweeps[0]!
      expect(amount).toBe(quote.returned)
      const messageKey = await readDepositMessageKey(
        publicClient,
        l1Deployment.tokenPortal,
        txHash,
        index,
      )
      expect(messageKey).not.toBeNull()
      await waitForSandboxL1ToL2Message(node, messageKey!, { timeoutSeconds: 300 })
      await tokens.claimSweptDeposit({
        inboxIndex: index,
        amount,
        recipient: user,
        sharedSecretSalt: sipa.messageSecret,
      })
      expect(await tokens.getBalance()).toBe(PAYLINK_AMOUNT - quote.burn + quote.returned)
    },
    TIMEOUT * 4,
  )
})
