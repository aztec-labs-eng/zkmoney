/**
 * ClaimFPC e2e: the broadcasts that post recovery entries on the Noticeboard beside a SIPA publish,
 * on the open rails the shipped deployment configures.
 *
 *  - A registration's broadcast rides the registration-broadcast rail (NameClaim gate, one use): the
 *    token's `SIPA` event, one deploy-and-sweep per route, and the sign-up's entries.
 *  - A backup rotation's broadcast rides the registration-gated rail: the same publish, and the
 *    entries for the two-key set.
 *
 * Every batch declares the flat caps, so a batch the rail admits mines within them. Each send is
 * metered (CLAIMFPC_GAS_REPORT=1), and the inventory checks the caps against those rows.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { bytesToHex, getAddress, keccak256, toBytes, type Hex } from "viem"
import { generatePrivateKey } from "viem/accounts"
import { buildSipaDeployAndSweepOperation } from "@obsidion/l1-contracts/sipa_sweep_operation.js"
import { BroadcasterContract } from "@obsidion/contracts"
import {
  SELF_BROADCAST_RESWEEPABLE,
  SipaSelfResolver,
  buildSipaBroadcast,
  L1OperationCondition,
  epochDay,
  getBroadcasterArtifact,
  type SelfResolvedSipa,
} from "../../src/index.js"
import {
  CLAIM_FPC_BATCH_CAPS,
  MAX_SPONSORED_CALLS,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  type ClaimFpcMeasuredTx,
  type ClaimFpcRailPolicy,
} from "../../src/feePaymentMethod/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import {
  NOTICEBOARD_POSTS_PER_CALL,
  noticeboardPostInteractions,
} from "../../src/services/noticeboard/noticeboard.js"
import {
  accountRecordEntries,
  backupPointerEntry,
  credentialListEntries,
  type RecoveryEntry,
} from "../../src/services/recovery/recoveryEntries.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { TIMEOUT, getChainTimestamp } from "../utils/index.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import {
  withClaimFpcGasCapture,
  withClaimFpcGasRecord,
} from "../utils/claimFpc/claimFpcGasRecorder.js"
import { sponsoredFeeFor } from "../utils/claimFpc/claimFpcShapes.js"
import {
  TEST_RAIL_REGISTERED,
  TEST_RAIL_REGISTRATION_BROADCAST,
  type ClaimFPCFixture,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  makeTestRegistrant,
  nameClaimGate,
  openRailSpec,
  registrationGate,
  sendRegistrationMessage,
  setupClaimFPC,
  testL1Client,
  testNamePortalAccount,
} from "../utils/claimFpc/claimFpcFixture.js"

const SETUP_TIMEOUT = 900_000
/** A registration's `registrationData` and its `proofs` with a 64-byte device credential id and a
 * backup, as the registration session encodes them: together they take the 4k broadcast tier. */
const REGISTRATION_DATA_BYTES = 384
const REGISTRATION_PROOFS_BYTES = 1472
/** The backup key's metadata: its envelope prefix and a 128-byte credential id. */
const BACKUP_METADATA_BYTES = 33 + 62 + 128

const PUBLISH = "oxide_token.notify_sipa_recipient"
const post = (calls: number) => Array.from({ length: calls }, () => "noticeboard.post")

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length))
const randomHex = (length: number): Hex => bytesToHex(random(length))
const randomUuid = () => crypto.randomUUID()

/**
 * A sign-up's or a rotation's entries: the account record with both keys, the backup's pointer,
 * and the credential list. A longer device credential id spans more logs. Each key carries where
 * its passkey lives, a password manager's and a security key's AAGUID. A sign-up's record also
 * carries a ticket's signed terms; a rotation's carries none.
 */
async function recoveryEntries(deviceIdBytes: number, listed: "both" | "backup") {
  const deviceId = randomHex(deviceIdBytes)
  const backupId = randomHex(128)
  return [
    ...(await accountRecordEntries(random(32), {
      sequence: 1n,
      rollupVersion: 1n,
      factory: getAddress(randomHex(20)),
      tag: "a".repeat(31),
      fee: 5_000_000n,
      salt: randomHex(32),
      keys: [
        {
          key: { qx: randomHex(32), qy: randomHex(32) },
          metadata: deviceId,
          facts: { aaguid: randomUuid(), securityKey: false, backupEligible: true },
        },
        {
          key: { qx: randomHex(32), qy: randomHex(32) },
          metadata: randomHex(BACKUP_METADATA_BYTES),
          facts: { aaguid: randomUuid(), securityKey: true, backupEligible: false },
        },
      ],
      ...(listed === "both" && {
        terms: {
          deadline: 4_000_000_000,
          signed: { minDeposit: 0n, reduced: true },
          paylink: { id: randomHex(32), deposit: false },
        },
      }),
    })),
    await backupPointerEntry(random(32), {
      account: getAddress(randomHex(20)),
      envelope: randomHex(62),
      key: { qx: randomHex(32), qy: randomHex(32) },
    }),
    ...(await credentialListEntries(
      randomHex(32),
      listed === "both" ? [deviceId, backupId] : [backupId],
    )),
  ]
}

describe("ClaimFPC: recovery entries beside a SIPA publish (e2e)", () => {
  let sandbox: OxideTokenSandbox
  let admin: BaseAccount
  let broadcaster: BroadcasterContract
  let fpc: ClaimFPCFixture
  let broadcastRail: ClaimFpcRailPolicy
  let registeredRail: ClaimFpcRailPolicy
  let resolved: SelfResolvedSipa

  async function freshUser(): Promise<ObsidionAccount> {
    const provider = new EcdsaK256AlphaAuthProvider(
      new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
    )
    return sandbox.wallet.createObsidionAccount(Fr.random(), provider)
  }

  /** The publish to `user` with `routes` deploy-and-sweeps, then the `post` calls for `entries`. */
  async function broadcastCalls(user: ObsidionAccount, routes: number, entries: RecoveryEntry[]) {
    const { l1Deployment, relayerWallet } = sandbox.oxideStack
    const token = l1Deployment.testToken
    const operations = Array.from({ length: routes }, () =>
      buildSipaDeployAndSweepOperation({
        sipa: resolved.sipaAddress,
        sipaFactory: l1Deployment.depositSIPAFactory,
        deployArgs: resolved.sipaArgs,
        sweepArgs: {
          token,
          relayer: relayerWallet.account!.address,
          intentData: randomHex(REGISTRATION_DATA_BYTES),
          proofs: randomHex(REGISTRATION_PROOFS_BYTES),
        },
        payoutToken: token,
        condition: L1OperationCondition.balance(
          EthAddress.fromString(token),
          EthAddress.fromString(resolved.sipaAddress),
        ),
      }),
    )
    const interactions = [
      ...buildSipaBroadcast(
        sandbox.tokenContract,
        broadcaster,
        {
          recipient: user.getAddress(),
          sharedSecretSalt: resolved.resolution.messageSecret,
          resweepable: SELF_BROADCAST_RESWEEPABLE,
          intentHash: resolved.intent.intentHash,
        },
        operations,
      ),
      ...(await noticeboardPostInteractions(sandbox.wallet, sandbox.contractService, entries)),
    ]
    return Promise.all(interactions.map(async (call) => (await call.request()).calls[0]!))
  }

  /** Sends `payload` declaring `rail`'s gas, records it under `flavor`, and returns its gas. */
  async function send(
    user: ObsidionAccount,
    rail: ClaimFpcRailPolicy,
    flavor: string,
    payload: ExecutionPayload,
  ): Promise<ClaimFpcMeasuredTx> {
    let gas: ClaimFpcMeasuredTx | undefined
    const opts = {
      from: NO_FROM,
      sendMessagesAs: user.getAddress(),
      additionalScopes: [user.getAddress()],
      fee: sponsoredFeeFor(rail.policy, flavor),
    }
    await sandbox.wallet.sendTx(
      payload,
      withClaimFpcGasRecord(
        flavor,
        payload,
        withClaimFpcGasCapture(payload, opts, (measured) => {
          gas = measured
        }),
      ),
    )
    return gas!
  }

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox()
    admin = sandbox.accounts[0]!
    const { wallet, node, sponsoredFeePaymentMethod } = sandbox

    const broadcasterArtifact = await getBroadcasterArtifact()
    broadcaster = (
      await BroadcasterContract.deploy(wallet, broadcasterArtifact).send({
        from: admin.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      })
    ).contract
    await wallet.registerContract(
      (await node.getContract(broadcaster.address))!,
      broadcasterArtifact,
    )

    const resolver = new SipaSelfResolver({
      stealthScalar: Fr.random().toBigInt(),
      selfSipaKey: Fr.random(),
    })
    resolved = await resolver.resolveAddress({
      user: (await freshUser()).getAddress(),
      recoveryAccount: sandbox.oxideStack.relayerWallet.account!.address,
      day: epochDay(await getChainTimestamp(node)),
      nonce: 1,
      publicClient: sandbox.oxideStack.publicClient,
      generation: sandbox.oxideStack.l1Deployment.generation,
      rollupVersion: sandbox.rollupVersion,
    })

    // The shipped rails: the registration broadcast's single use, and the refilling rail after it.
    fpc = await setupClaimFPC(
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([
        openRailSpec({
          name: TEST_RAIL_REGISTRATION_BROADCAST,
          gate: "nameClaim",
          maxTx: 1,
          refillPeriodSeconds: 0n,
        }),
        openRailSpec({ gate: "registration", maxTx: 10 }),
      ]),
    )
    broadcastRail = fixtureRail(fpc, TEST_RAIL_REGISTRATION_BROADCAST)
    registeredRail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
  }, SETUP_TIMEOUT)

  // One route sweeps the sandbox's fee row; mainnet's fee row takes three tokens. A device
  // credential id past about 300 bytes spreads the sign-up over six entries, and WebAuthn's longest,
  // 1023 bytes, over eight.
  it.each([
    { routes: 1, deviceIdBytes: 64, entries: 4 },
    { routes: 1, deviceIdBytes: 431, entries: 6 },
    { routes: 3, deviceIdBytes: 64, entries: 4 },
    { routes: 3, deviceIdBytes: 1023, entries: 8 },
  ])(
    "admits a registration broadcast with $routes route(s) and $entries recovery entries",
    async ({ routes, deviceIdBytes, entries: count }) => {
      const user = await freshUser()
      const entries = await recoveryEntries(deviceIdBytes, "both")
      expect(entries).toHaveLength(count)
      const innerCalls = await broadcastCalls(user, routes, entries)
      expect(innerCalls.length).toBeLessThanOrEqual(MAX_SPONSORED_CALLS)
      const tiers = innerCalls.slice(1, 1 + routes).map((call) => `broadcaster.${call.name}`)
      expect(tiers).toEqual(Array(routes).fill("broadcaster.broadcast_l1_operation_4k"))

      const { witness } = await makeNameClaimWitness(
        user.getAddress(),
        toBytes(keccak256(toBytes(`recovery-broadcast-${routes}-${count}`))),
        generatePrivateKey(),
      )
      const posts = Math.ceil(count / NOTICEBOARD_POSTS_PER_CALL)
      const flavor = `subscribe[nameClaim,${[PUBLISH, ...tiers, ...post(posts)].join(",")}]`
      const gas = await send(
        user,
        broadcastRail,
        flavor,
        await buildClaimSubscribePayload({
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: broadcastRail.railId,
          policy: broadcastRail.policy,
          user: user.getAddress(),
          innerCalls,
          gate: nameClaimGate(witness),
        }),
      )
      expect(gas.daGas).toBeLessThanOrEqual(CLAIM_FPC_BATCH_CAPS.daGas)
      expect(gas.l2Gas).toBeLessThanOrEqual(CLAIM_FPC_BATCH_CAPS.l2Gas)
    },
    TIMEOUT * 2,
  )

  it(
    "admits a backup rotation's broadcast with its recovery entries on the registration-gated rail",
    async () => {
      const user = await freshUser()
      const registrant = makeTestRegistrant()
      const nodeInfo = await sandbox.node.getNodeInfo()
      const message = await sendRegistrationMessage(
        testL1Client(testNamePortalAccount()),
        nodeInfo.l1ContractAddresses.inboxAddress.toString() as Hex,
        fpc.fpcAddress,
        registrant,
        { rollupVersion: nodeInfo.rollupVersion },
      )
      await waitForSandboxL1ToL2Message(sandbox.wallet.node, message.messageHash, {
        timeoutSeconds: 120,
      })
      const common = {
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: registeredRail.railId,
        policy: registeredRail.policy,
        user: user.getAddress(),
      }

      // The account's first rotation subscribes; a later one rides its subscription. The last
      // carries WebAuthn's longest device credential id over mainnet's three routes.
      for (const [routes, deviceIdBytes, count, subscribe] of [
        [1, 64, 4, true],
        [1, 431, 5, false],
        [3, 1023, 6, false],
      ] as const) {
        const entries = await recoveryEntries(deviceIdBytes, "backup")
        expect(entries).toHaveLength(count)
        const innerCalls = await broadcastCalls(user, routes, entries)
        expect(innerCalls.length).toBeLessThanOrEqual(MAX_SPONSORED_CALLS)
        const shape = [
          PUBLISH,
          ...innerCalls.slice(1, 1 + routes).map((call) => `broadcaster.${call.name}`),
          ...post(Math.ceil(count / NOTICEBOARD_POSTS_PER_CALL)),
        ]
        const payload = subscribe
          ? await buildClaimSubscribePayload({
              ...common,
              innerCalls,
              gate: registrationGate(registrant, { leafIndex: message.leafIndex }),
            })
          : await buildClaimSponsorPayload({ ...common, innerCalls })
        const flavor = subscribe
          ? `subscribe[registration,${shape.join(",")}]`
          : `sponsor[${shape.join(",")}]`
        const gas = await send(user, registeredRail, flavor, payload)
        expect(gas.daGas).toBeLessThanOrEqual(CLAIM_FPC_BATCH_CAPS.daGas)
        expect(gas.l2Gas).toBeLessThanOrEqual(CLAIM_FPC_BATCH_CAPS.l2Gas)
      }
    },
    TIMEOUT * 3,
  )
})
