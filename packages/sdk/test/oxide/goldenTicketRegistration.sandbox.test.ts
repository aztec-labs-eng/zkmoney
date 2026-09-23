/**
 * The golden ticket end to end on one sandbox stack: a paylink recipient with no account proves the
 * link to a real account-service, gets the reduced schedule, exits the link's whole escrow to their
 * registration SIPA on the link's voucher, the withdrawal is finalized on L1, the SIPA is swept, the
 * name lands in the registry and the rest of the payment comes back as an L2 deposit. Nothing is
 * mocked: the service runs in-process over Postgres, the proof is real, the L1 contracts are the
 * harness's registration stack.
 */
import { execSync } from "node:child_process"
import { readFileSync, readdirSync, rmSync } from "node:fs"
import { resolve } from "node:path"
import type { AddressInfo } from "node:net"
import { createHash, randomBytes } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { encodeAbiParameters, keccak256, toBytes, toHex, type Address, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"
import { Noir, type CompiledCircuit } from "@aztec/noir-noir_js"
import {
  accountPersonalSignHash,
  buildR1InstallUserOp,
  getUserOpHash,
  getAuthKeys,
  CANONICAL_ENTRY_POINT_V08,
  encodeRegistrationIntentData,
  encodeRegistrationRecord,
  predictAccountAddressLocally,
  predictSIPA,
  readRegistrationController,
  readUserAddress,
  TestERC20Abi,
  encodeDeploySIPA,
  OxidePortalAbi,
  type RegistrationIntent,
  type SipaDeployArgs,
} from "@oxide/l1-contracts"
import { p256 } from "@noble/curves/p256"
import { secp256k1 } from "@noble/curves/secp256k1"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  GOLDEN_TICKET_PROVER_TIP,
  goldenTicketQuote,
  WITHDRAW_PROCESSOR_TIP,
} from "@obsidion/core/constants"
import { exitPaylinkWithVoucher } from "../../src/services/paylink/paylinkVoucher.js"
import {
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
  type ClaimFpcRailPolicy,
} from "../../src/feePaymentMethod/index.js"
import { ensureContractRegisteredInPXE } from "@obsidion/contracts"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { ClaimSponsorContext } from "../../src/services/claimSponsor.js"
import { PaylinkService, type PaylinkParams } from "../../src/services/PaylinkService.js"
import {
  buildGoldenTicketWitness,
  paylinkClassIds,
} from "../../src/services/paylink/goldenTicket.js"
import {
  buildRegistrationSweepCall,
  readDepositFee,
  readDepositMessageKey,
  readSweepEvents,
} from "../../src/services/sipaClaim.js"
import { readRegistrationSIPAImplementation } from "../../src/services/sipaIntents.js"
import { SipaSelfResolver } from "../../src/services/sipaSelfResolve.js"
import { TokenService } from "../../src/services/TokenService.js"
import { epochDay, waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { getChainTimestamp, waitForPaylinkDepositMined, TIMEOUT } from "../utils/index.js"
import { SANDBOX_URL } from "../utils/constants.js"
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
  TEST_RAIL_VOUCHER,
  voucherRailSpec,
} from "../utils/claimFpcFixture.js"
import { setupOxideTokenSandbox } from "../utils/oxideTokenSandbox.js"
import { finalizePaylinkWithdrawal } from "../utils/finalizePaylinkWithdrawal.js"
import { createApp } from "../../../backend/account-service/app.js"
import { createPool } from "../../../backend/account-service/src/db/pool.js"
import type { AccountServiceConfig } from "../../../backend/account-service/src/config.js"

const PAYLINK_AMOUNT = 10n * 10n ** 18n
/** The portal's cut on each leg, so the round trip pays it twice as a real deployment does. */
const FPC_FUNDING_CUT = 10n ** 17n
const CREATOR_BOOTSTRAP_PK =
  "0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318" as Hex
const CIRCUIT_PATH = resolve(
  __dirname,
  "../../../contracts/src/artifacts/target/golden_ticket/golden_ticket.json",
)
const MIGRATIONS = resolve(__dirname, "../../../backend/account-service/src/db/migrations")
/** One container per run, so two runs on one Docker daemon never remove each other's database. */
const DB_CONTAINER = `golden-ticket-e2e-db-${process.pid}-${randomBytes(4).toString("hex")}`
/** Unset, Docker picks a free host port; set, the run binds this one. */
const DB_PORT = process.env.GOLDEN_TICKET_E2E_DB_PORT
const E2E_TIMEOUT = 20 * 60_000

const DOMAIN_OWNER_PK = generatePrivateKey()
const domainOwner = privateKeyToAccount(DOMAIN_OWNER_PK)
const preimageHash = (preimage: string) =>
  `0x${createHash("sha256").update(preimage, "utf-8").digest("hex")}` as Hex

let dbStarted = false

/**
 * This run's database: brought up, waited for, then migrated once. The migrations are not
 * idempotent, so they run only against a server that answered, and one that fails reports itself
 * instead of being replayed from the top until the wait gives up.
 */
async function startPostgres(): Promise<void> {
  const publish = DB_PORT ? `-p ${Number(DB_PORT)}:5432` : "-p 127.0.0.1::5432"
  execSync(
    `docker run -d --name ${DB_CONTAINER} -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres ` +
      `-e POSTGRES_DB=golden_ticket_e2e ${publish} --tmpfs /var/lib/postgresql/data postgres:16-alpine`,
    { stdio: "pipe" },
  )
  dbStarted = true
  const port = DB_PORT ? Number(DB_PORT) : hostPort()
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/golden_ticket_e2e`
  await waitForPostgres(port)
  const pool = createPool()
  try {
    for (const file of readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      await pool.query(readFileSync(resolve(MIGRATIONS, file), "utf-8"))
    }
  } finally {
    await pool.end().catch(() => undefined)
  }
}

/** The host port Docker mapped this run's container to. */
function hostPort(): number {
  const out = execSync(`docker port ${DB_CONTAINER} 5432/tcp`, { stdio: "pipe" }).toString()
  const port = out
    .split("\n")
    .map((line) => /:(\d+)\s*$/.exec(line)?.[1])
    .find(Boolean)
  if (!port) throw new Error(`docker port ${DB_CONTAINER} gave no host port: ${out}`)
  return Number(port)
}

async function waitForPostgres(port: number): Promise<void> {
  const deadline = Date.now() + 30_000
  let last: unknown
  while (Date.now() < deadline) {
    const pool = createPool()
    try {
      await pool.query("SELECT 1")
      return
    } catch (err) {
      last = err
      await new Promise((r) => setTimeout(r, 500))
    } finally {
      await pool.end().catch(() => undefined)
    }
  }
  throw new Error(
    `Postgres did not come up on ${port}: ${last instanceof Error ? last.message : String(last)}`,
  )
}

/** Removes the container this run created, and only that one. */
function stopPostgres(): void {
  if (!dbStarted) return
  dbStarted = false
  execSync(`docker rm -f ${DB_CONTAINER}`, { stdio: "pipe" })
}

function dockerAvailable(): boolean {
  try {
    execSync("docker info", { stdio: "pipe" })
    return true
  } catch {
    return false
  }
}

describe.skipIf(!dockerAvailable())(
  "golden ticket: a paylink registers its recipient's tag on one sandbox stack (e2e)",
  () => {
    let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
    let fpc: ClaimFPCFixture
    let openRail: ClaimFpcRailPolicy
    let voucherRail: ClaimFpcRailPolicy
    let creator: ObsidionAccount
    let creatorPaylinks: PaylinkService
    let tokenAddress: AztecAddress
    let sweepFee: bigint
    let service: { base: string; shutdown: () => Promise<void> }
    /** The recipient's PXE and its store on disk, both this suite's to stop and remove. */
    let recipient: ObsidionWalletTest | undefined
    let recipientDir: string | undefined

    const sponsorOn = (rail: ClaimFpcRailPolicy): ClaimSponsorContext => ({
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      gate: rail.gate,
      policy: rail.policy,
    })

    beforeAll(async () => {
      const relayer = sandbox?.oxideStack.relayerWallet.account?.address
      sandbox = await setupOxideTokenSandbox({
        initialFundHuman: "1000",
        registration: {
          domainOwner: domainOwner.address,
          feeBeneficiary: privateKeyToAccount(CREATOR_BOOTSTRAP_PK).address,
          registrationMin: 5n * 10n ** 18n,
          registrationFee: 10n * 10n ** 18n,
          fpcFundingCut: FPC_FUNDING_CUT,
        },
      })
      void relayer
      const { wallet, tokenContract, teeSigner, contractService } = sandbox
      tokenAddress = tokenContract.address
      const l1 = sandbox.oxideStack.l1Deployment
      sweepFee = await readDepositFee(
        sandbox.oxideStack.publicClient,
        l1.registrationSIPAImplementation,
      )

      // The creator: a registered account with an allowance on the registered rail, as in production.
      const provider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      creator = await wallet.createObsidionAccount(Fr.random(), provider)
      await sandbox.fundPrivateBalance({
        amount: PAYLINK_AMOUNT * 10n,
        recipient: creator.getAddress(),
      })
      const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
      const accountContract = Contract.at(creator.getAddress(), accountArtifact, wallet)
      fpc = await setupClaimFPC(
        wallet,
        sandbox.accounts[0]!,
        sandbox.sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig([openRailSpec({ maxTx: 16 }), voucherRailSpec()]),
      )
      openRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
      voucherRail = fixtureRail(fpc, TEST_RAIL_VOUCHER)
      const { witness } = await makeNameClaimWitness(
        creator.getAddress(),
        toBytes(keccak256(toBytes("creator"))),
        CREATOR_BOOTSTRAP_PK,
      )

      const authorizeCall = (
        await accountContract.methods.authorize_intents!(padIntentHashes([])).request()
      ).calls[0]!
      const payload = await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: openRail.railId,
        policy: openRail.policy,
        user: creator.getAddress(),
        innerCalls: [authorizeCall],
        classWitnesses: [await classWitnessFor(await creator.getContractInstance())],
        combinedAuthWitness: await provider.createAuthWit(
          await computeIntentsOnlyAuthWitHash(
            creator.getAddress(),
            { chainId: creator.getChainId(), version: creator.getVersion() },
            [],
          ),
        ),
        gate: nameClaimGate(witness),
      })
      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: creator.getAddress(),
        additionalScopes: [creator.getAddress()],
        fee: claimFpcSponsoredFee(openRail.policy, []),
      })
      creatorPaylinks = new PaylinkService(
        wallet,
        creator,
        await TokenService.create(wallet, creator, tokenAddress, teeSigner),
        contractService,
        undefined,
        teeSigner,
      )

      // The account-service, for real: bootstrap-key gate, terms signed by the registry's domain
      // owner, the golden ticket configured for this stack's token and paylink classes.
      await startPostgres()
      const registrationController = await readRegistrationController(
        sandbox.oxideStack.publicClient,
        l1.nameRegistry,
      )
      const [direct, email] = await paylinkClassIds(contractService)
      const config: AccountServiceConfig = {
        port: 0,
        enabledServices: ["domain"],
        IS_TEST_MODE: false,
        freeze: false,
        chainId: 31337n,
        registry: l1.nameRegistry,
        registrationController,
        accountFactory: l1.accountFactory!,
        domainOwnerPrivateKey: DOMAIN_OWNER_PK,
        domainValidityWindowSeconds: 86_400,
        reservationLeaseSeconds: 120,
        reservationHoldSeconds: 1_296_000,
        maxClaimAttempts: 5,
        registrationFee: 10n * 10n ** 18n,
        registrationMin: 5n * 10n ** 18n,
        registrationSweepFee: sweepFee,
        entitlementsToken: "",
        // The earned schedule stays what the campaign quotes; the ticket buys its own, with no
        // minimum, out of the same cap.
        earnedFee: sweepFee,
        earnedMin: 44n * 10n ** 17n,
        earnedTagMax: 100,
        ticketFee: sweepFee,
        ticketMin: 0n,
        rateLimitPepper: "golden-ticket-e2e",
        trustedProxyToken: "",
        l1RpcUrl: process.env.SANDBOX_L1_RPC_URL || "http://127.0.0.1:8545",
        l1RpcSource: "env",
        acceptedCredentials: ["bootstrap-key"],
        goldenTicket: {
          threshold: PAYLINK_AMOUNT / 2n,
          token: tokenAddress.toString() as Hex,
          classIds: [direct.toString() as Hex, email.toString() as Hex],
          nodeUrl: SANDBOX_URL,
          rootWindowBlocks: 200,
          paused: false,
        },
      }
      const { app, shutdown } = await createApp(config)
      const server = app.listen(0)
      await new Promise((r) => server.once("listening", r))
      const port = (server.address() as AddressInfo).port
      service = {
        base: `http://127.0.0.1:${port}`,
        shutdown: async () => {
          await new Promise<void>((r) => server.close(() => r()))
          await shutdown()
        },
      }
    }, E2E_TIMEOUT)

    afterAll(async () => {
      await recipient?.stop().catch(() => undefined)
      if (recipientDir)
        rmSync(resolve(process.cwd(), recipientDir), { recursive: true, force: true })
      await service?.shutdown().catch(() => undefined)
      stopPostgres()
    })

    it(
      "ticket → reduced terms → the whole escrow exits to the SIPA on the voucher → finalize → sweep → registered → the rest returns",
      async () => {
        const { node, contractService, teeSigner } = sandbox
        const publicClient = sandbox.oxideStack.publicClient
        const l1 = sandbox.oxideStack.l1Deployment

        // 1. The creator mints a link with a voucher, above the ticket threshold.
        const created = await creatorPaylinks.createSponsoredPaylink(
          {
            amount: PAYLINK_AMOUNT,
            token: tokenAddress,
            window: {
              fromClaimable: 0n,
              untilClaimable: BigInt((await getChainTimestamp(node)) + 86_400),
              refundableUntil: 0n,
            },
            masterSecret: Fr.random(),
            voucher: { railId: voucherRail.railId },
          },
          sponsorOn(openRail),
        )
        await waitForPaylinkDepositMined(node, created)
        const params = (await PaylinkService.parsePaylinkUrl(
          await creatorPaylinks.generatePaymentLink(created),
        )) as PaylinkParams

        // 2. The recipient: a fresh PXE, a fresh bootstrap key, an account nothing on chain knows yet.
        recipientDir = `pxe-gt-e2e-${Date.now()}`
        const holder = await ObsidionWalletTest.create(node, { dataDirectory: recipientDir })
        recipient = holder
        const bootstrap = privateKeyToAccount(generatePrivateKey())
        const subject = bootstrap.address.toLowerCase()
        const owner = predictAccountAddressLocally(l1.accountFactory!, bootstrap.address)
        const provider = new EcdsaK256AlphaAuthProvider(
          new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
        )
        const secret = Fr.random()
        const fresh = await holder.createObsidionAccount(secret, provider)
        await holder.registerContract(
          await fresh.getContractInstance(),
          await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest),
          secret,
        )
        await ensureContractRegisteredInPXE(holder.pxe, node, tokenAddress, () =>
          contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken),
        )
        const l2Address = fresh.getAddress()

        // 3. The ticket: prove the link, redeem it, then claim the name and read reduced terms back.
        const ticket = await buildGoldenTicketWitness({ wallet: holder, contractService }, params, {
          threshold: PAYLINK_AMOUNT / 2n,
          owner: EthAddress.fromString(bootstrap.address),
        })
        const circuit = JSON.parse(readFileSync(CIRCUIT_PATH, "utf-8")) as CompiledCircuit
        const { witness } = await new Noir(circuit).execute(ticket.inputs as never)
        const api = await Barretenberg.new({})
        let proofHex: Hex
        try {
          const proof = await new UltraHonkBackend(circuit.bytecode, api).generateProof(witness)
          proofHex = `0x${Buffer.from(proof.proof).toString("hex")}`
        } finally {
          await api.destroy()
        }
        const post = async (path: string, preimage: string, body: object) => {
          const res = await fetch(`${service.base}${path}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              [BOOTSTRAP_SIGNATURE_HEADER]: await bootstrap.sign({ hash: preimageHash(preimage) }),
            },
            body: JSON.stringify(body),
          })
          return { status: res.status, json: (await res.json()) as Record<string, unknown> }
        }
        const nullifier = ticket.nullifier.toString()
        const redeemed = await post(
          "/domain/golden-ticket",
          `OBSIDION_ACCT_AUTH_V1:GOLDEN_TICKET:${nullifier}:${subject}`,
          {
            keyId: subject,
            proof: proofHex,
            root: ticket.publicInputs.root.toString(),
            blockNumber: ticket.publicInputs.blockNumber,
            owner: subject,
            nullifier,
          },
        )
        expect(redeemed).toEqual({ status: 200, json: { status: "created" } })

        const nameHash = keccak256(toBytes(`golden-${Date.now()}`))
        const signed = await post(
          "/domain/sign",
          `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${nameHash.toLowerCase()}:${owner.toLowerCase()}`,
          { keyId: subject, nameHash, userAddress: owner },
        )
        expect(signed.status).toBe(200)
        const claim = signed.json as {
          signature: Hex
          nonce: string
          deadline: string
          terms: {
            fee: string
            minDeposit: string
            nonce: string
            deadline: string
            signature: Hex
          }
        }
        expect(BigInt(claim.terms.fee)).toBe(sweepFee)
        expect(BigInt(claim.terms.minDeposit)).toBe(0n)

        // 4. Derive the registration SIPA from the reduced terms, exactly as the wallet does.
        const stealthScalar =
          BigInt(`0x${Buffer.from(Fr.random().toBuffer()).toString("hex")}`) % secp256k1.CURVE.n
        const resolverScalar = BigInt(`0x${"5a".repeat(31)}01`)
        const resolverPoint = secp256k1.ProjectivePoint.BASE.multiply(resolverScalar).toAffine()
        const resolver = new SipaSelfResolver(stealthScalar, {
          x: resolverPoint.x,
          y: resolverPoint.y,
        })
        const day = epochDay((await publicClient.getBlock()).timestamp)
        const resolution = await resolver.resolve(l2Address, day, 7, EthAddress.fromString(owner))
        const beneficiary = privateKeyToAccount(CREATOR_BOOTSTRAP_PK).address
        const intent: RegistrationIntent = {
          owner,
          nameHash,
          record: {
            l2Address: l2Address.toString() as Hex,
            rollupVersion: sandbox.rollupVersion,
            publicKey: { x: resolver.userPublicKey.x, y: resolver.userPublicKey.y },
            resolverOperator: domainOwner.address,
          },
          fee: BigInt(claim.terms.fee),
          beneficiary,
          recipientCommitment: resolution.recipientHash.toString() as Hex,
          namePortalRecipient: toHex(fpc.fpcAddress.toBuffer(), { size: 32 }),
        }
        const registrationData = encodeRegistrationIntentData(intent)
        const recordData = encodeRegistrationRecord(owner, nameHash, intent.record)
        const intentHash = keccak256(registrationData)
        const implementation = await readRegistrationSIPAImplementation(
          publicClient,
          l1.sipaFactory,
          l1.pool,
        )
        const sipaArgs: SipaDeployArgs = {
          implementation,
          intentHash,
          recoveryCommitment: resolution.recoveryCommitment.toString() as Hex,
          rollupVersion: sandbox.rollupVersion,
          resweepable: false,
        }
        const sipaAddress = await predictSIPA(
          publicClient,
          l1.sipaFactory,
          implementation,
          intentHash,
          sipaArgs.recoveryCommitment,
          sandbox.rollupVersion,
          false,
        )
        // The controller verifies the consent as the owner account's signature: the bootstrap key
        // signs the digest under the account's personal-sign domain.
        const consentSig = await bootstrap.sign({
          hash: accountPersonalSignHash(
            owner,
            31337,
            keccak256(
              encodeAbiParameters(
                [{ type: "bytes" }, { type: "uint256" }, { type: "address" }, { type: "address" }],
                [recordData, 31337n, l1.accountMetadataRegistry, sipaAddress],
              ),
            ),
          ),
        })

        // 5. One voucher batch, no account call: the whole escrow exits to the SIPA with both tips.
        const svc = new PaylinkService(
          holder,
          fresh,
          await TokenService.create(holder, fresh, tokenAddress, teeSigner),
          contractService,
          undefined,
          teeSigner,
        )

        // The note funds the whole round trip: the withdrawal's cut and tips come off on release,
        // the fee and the return deposit's cut on the sweep, and the rest bridges back. The minimum
        // the note must exceed is priced exactly as the wallet prices it.
        const fundingCut = (await publicClient.readContract({
          address: l1.tokenPortal,
          abi: OxidePortalAbi,
          functionName: "FPC_FUNDING_CUT",
        })) as bigint
        expect(fundingCut).toBe(FPC_FUNDING_CUT)
        const quote = goldenTicketQuote(
          { fee: BigInt(claim.terms.fee), min: BigInt(claim.terms.minDeposit) },
          {
            withdrawalCut: fundingCut,
            depositCut: fundingCut,
            processorTip: WITHDRAW_PROCESSOR_TIP,
            proverTip: GOLDEN_TICKET_PROVER_TIP,
            bridgeRemainder: GOLDEN_TICKET_BRIDGE_REMAINDER,
          },
        )
        expect(quote.sipaTarget).toBe(sweepFee + fundingCut + GOLDEN_TICKET_BRIDGE_REMAINDER)
        expect(PAYLINK_AMOUNT).toBeGreaterThan(quote.burn)
        const sipaBalance =
          PAYLINK_AMOUNT - WITHDRAW_PROCESSOR_TIP - GOLDEN_TICKET_PROVER_TIP - fundingCut
        const returned = sipaBalance - BigInt(claim.terms.fee) - fundingCut
        console.log(
          `[golden-ticket e2e] escrow=${PAYLINK_AMOUNT} minimum=${quote.burn} sipaBalance=${sipaBalance} returned=${returned} fee=${claim.terms.fee} cut=${fundingCut}`,
        )
        const burnTx = (
          await exitPaylinkWithVoucher({
            wallet: holder,
            contractService,
            sponsor: sponsorOn(voucherRail),
            params,
            tokenAddress,
            signer: teeSigner,
            l1Recipient: EthAddress.fromString(sipaAddress),
            processorTip: WITHDRAW_PROCESSOR_TIP,
            proverTip: GOLDEN_TICKET_PROVER_TIP,
            expectedAmount: PAYLINK_AMOUNT,
            withdrawal: sandbox.withdrawal,
          })
        ).txHash

        // Nothing is spendable until the return lands.
        expect(await svc["tokenService"].getBalance()).toBe(0n)

        // 6. The processor finalizes the withdrawal: tips and the first cut come off, the SIPA holds
        //    the rest.
        await finalizePaylinkWithdrawal(sandbox, burnTx as Hex, sipaAddress, sipaBalance)

        // 7. The relayer deploys and sweeps the SIPA with the reduced terms; the name registers.
        const relayerWallet = sandbox.oxideStack.relayerWallet
        const relayerAddress = relayerWallet.account!.address
        const send = async (to: Address, data: Hex) => {
          const hash = await relayerWallet.sendTransaction({
            to,
            data,
            account: relayerWallet.account!,
            chain: null,
          })
          const receipt = await publicClient.waitForTransactionReceipt({ hash })
          expect(receipt.status).toBe("success")
        }
        await send(l1.sipaFactory, encodeDeploySIPA(sipaArgs))
        const r1PublicKey = p256.getPublicKey(p256.utils.randomPrivateKey(), false)
        const r1Key = { qx: toHex(r1PublicKey.slice(1, 33)), qy: toHex(r1PublicKey.slice(33, 65)) }
        const metadata = toHex("golden-ticket-e2e-credential")
        const installOp = buildR1InstallUserOp(owner, 0n, r1Key, metadata)
        const signature = await bootstrap.sign({
          hash: await getUserOpHash(publicClient, CANONICAL_ENTRY_POINT_V08, installOp),
        })
        const sweep = buildRegistrationSweepCall({
          r1Install: { ...r1Key, metadata, signature },
          deployed: true,
          sipaFactory: l1.sipaFactory,
          sipa: sipaAddress,
          deployArgs: sipaArgs,
          registrationData,
          consentSig,
          bootstrap: bootstrap.address,
          domainAuth: {
            nonce: BigInt(claim.nonce),
            deadline: BigInt(claim.deadline),
            signature: claim.signature,
          },
          signedTerms: {
            fee: BigInt(claim.terms.fee),
            minDeposit: BigInt(claim.terms.minDeposit),
            nonce: BigInt(claim.terms.nonce),
            deadline: BigInt(claim.terms.deadline),
            signature: claim.terms.signature,
          },
          token: l1.testToken,
          relayer: relayerAddress,
        })
        await send(sweep.to, sweep.data)
        expect(await getAuthKeys(publicClient, owner)).toContainEqual({ key: r1Key, metadata })

        expect((await readUserAddress(publicClient, l1.nameRegistry, nameHash)).toLowerCase()).toBe(
          owner.toLowerCase(),
        )
        // The sweep fee went to the relayer and the remainder bridged back; the tag itself cost nothing.
        const sipaLeft = (await publicClient.readContract({
          address: l1.testToken,
          abi: TestERC20Abi,
          functionName: "balanceOf",
          args: [sipaAddress],
        })) as bigint
        expect(sipaLeft).toBe(0n)

        // 8. What the sweep sent back is the SIPA balance less the fee and the second cut, and it is
        //    a claimable L2 deposit for the recipient: the eventual balance is that return, which
        //    equals the whole note less every deduction.
        const sweeps = await readSweepEvents(publicClient, sipaAddress)
        expect(sweeps).toHaveLength(1)
        expect(sweeps[0]!.amount).toBe(returned)
        expect(returned).toBe(PAYLINK_AMOUNT - quote.burn + quote.returned)
        const messageKey = await readDepositMessageKey(
          publicClient,
          l1.tokenPortal,
          sweeps[0]!.txHash,
          sweeps[0]!.index,
        )
        expect(messageKey).not.toBeNull()
        await waitForSandboxL1ToL2Message(sandbox.wallet, sandbox.accounts[0]!, messageKey!, {
          timeoutSeconds: 300,
          feePaymentMethod: sandbox.sponsoredFeePaymentMethod,
        })
        await sandbox.tokenContract
          .withWallet(holder)
          .methods.store_deposit(
            new Fr(sweeps[0]!.index),
            sweeps[0]!.amount,
            fresh.getAddress(),
            resolution.messageSecret,
          )
          .simulate({ from: fresh.getAddress() })
        expect(await svc["tokenService"].getBalance()).toBe(returned)
      },
      E2E_TIMEOUT,
    )
  },
)
