/**
 * A verified SIPA's authorization rides ClaimFPC's registered rail. The `sponsor` batch carries
 * `DepositAuth.authorize`, sent `from: NO_FROM` with the account in `additionalScopes`, so the PXE
 * reads the account's credential note while the account contract neither runs nor signs.
 * `DepositAuth` and `StubCredentials` are Oxide's pinned contracts, deployed here.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { collectNested, type ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { authorizationLeaf } from "@oxide/oxide-lib/authorization.js"
import type { Hex } from "viem"
import { buildVerifiedAuthorization } from "../../src/index.js"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  type ClaimFpcRailPolicy,
} from "../../src/feePaymentMethod/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { TIMEOUT, getChainTimestamp } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { sponsoredFeeFor } from "../utils/claimFpc/claimFpcShapes.js"
import {
  TEST_RAIL_REGISTERED,
  type ClaimFPCFixture,
  fixtureRail,
  makeTestClaimFpcConfig,
  makeTestRegistrant,
  openRailSpec,
  registrationGate,
  sendRegistrationMessage,
  setupClaimFPC,
  testL1Client,
  testNamePortalAccount,
} from "../utils/claimFpc/claimFpcFixture.js"

const TIER = 0
const LIMIT = 10n ** 21n
const DAY = 86_400n
/** The verified portal the authorization is sent to. Only its address enters the L2 message. */
const PORTAL = EthAddress.random()
const SETUP_TIMEOUT = 900_000

/** The alpha signer, counting the signatures the account is asked for. */
class CountingAuthProvider extends EcdsaK256AlphaAuthProvider {
  signatures = 0
  override createAuthWit(messageHash: Fr) {
    this.signatures++
    return super.createAuthWit(messageHash)
  }
}

/** Oxide's pinned artifact of `name`. */
async function oxideArtifact(name: string) {
  const json = await import(`@oxide/noir-contracts.js/artifacts/${name}`, {
    with: { type: "json" },
  })
  return loadContractArtifact(json.default as NoirCompiledContract)
}

describe("ClaimFPC: a verified SIPA's authorization on the registered rail (e2e)", () => {
  let wallet: ObsidionWalletTest
  let node: AztecNode
  let auth: CountingAuthProvider
  let user: ObsidionAccount
  let depositAuth: Contract
  let fpc: ClaimFPCFixture
  let rail: ClaimFpcRailPolicy
  let deadline: bigint

  /** The wallet's dispatch of a batch on the rail: no account entrypoint, the account in scope. */
  const railOptions = (flavor: string) => ({
    from: NO_FROM,
    sendMessagesAs: user.getAddress(),
    additionalScopes: [user.getAddress()],
    fee: sponsoredFeeFor(rail.policy, flavor),
  })

  beforeAll(async () => {
    const setup = await setupTest()
    wallet = setup.wallet
    node = setup.node
    const admin: BaseAccount = setup.accounts[0]!
    const fee = { paymentMethod: setup.sponsoredFeePaymentMethod }

    auth = new CountingAuthProvider(new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer())
    user = await wallet.createObsidionAccount(Fr.random(), auth)

    const { contract: credentials } = await Contract.deploy(
      wallet,
      await oxideArtifact("stub_credentials_contract-StubCredentials"),
      [],
    ).send({ from: admin.getAddress(), fee })
    ;({ contract: depositAuth } = await Contract.deploy(
      wallet,
      await oxideArtifact("deposit_auth_contract-DepositAuth"),
      [admin.getAddress()],
    ).send({ from: admin.getAddress(), fee }))
    await depositAuth.methods
      .add_tier({ credentials: credentials.address, policy_id: TIER })
      .send({ from: admin.getAddress(), fee })
    await depositAuth.methods.set_limit(TIER, PORTAL, LIMIT).send({ from: admin.getAddress(), fee })

    // The account takes its credential from the stub, which checks no proof.
    deadline = BigInt(await getChainTimestamp(node)) + DAY
    await credentials.methods
      .issue(TIER, deadline + 30n * DAY)
      .send({ from: user.getAddress(), fee })

    // The open rail as the shipped deployment has it, entered through the registration gate.
    fpc = await setupClaimFPC(
      wallet,
      admin,
      setup.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ gate: "registration" })]),
    )
    rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    const nodeInfo = await node.getNodeInfo()
    const registrant = makeTestRegistrant()
    const message = await sendRegistrationMessage(
      testL1Client(testNamePortalAccount()),
      nodeInfo.l1ContractAddresses.inboxAddress.toString() as Hex,
      fpc.fpcAddress,
      registrant,
      { rollupVersion: nodeInfo.rollupVersion },
    )
    await waitForSandboxL1ToL2Message(node, message.messageHash, { timeoutSeconds: 120 })
    // A batch carries at least one call: this one reads the credential and changes nothing.
    const check = await credentials.methods
      .assert_valid_until(user.getAddress(), TIER, deadline)
      .request()
    await wallet.sendTx(
      await buildClaimSubscribePayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: rail.railId,
        policy: rail.policy,
        user: user.getAddress(),
        innerCalls: check.calls,
        gate: registrationGate(registrant, { leafIndex: message.leafIndex }),
      }),
      railOptions("subscribe[registration,stub_credentials.assert_valid_until]"),
    )
  }, SETUP_TIMEOUT)

  it(
    "sends the authorization with no call to or signature from the account",
    async () => {
      const { innerCalls, authorization } = await buildVerifiedAuthorization(
        depositAuth,
        {
          user: user.getAddress(),
          portal: PORTAL,
          depositor: EthAddress.random(),
          salt: Fr.random(),
          tier: TIER,
          held: TIER,
          deadline,
        },
        { from: NO_FROM },
      )
      const payload: ExecutionPayload = await buildClaimSponsorPayload({
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        railId: rail.railId,
        policy: rail.policy,
        user: user.getAddress(),
        innerCalls,
      })
      const options = railOptions("sponsor[deposit_auth.authorize]")

      const { privateExecutionResult } = await wallet.simulateTx(payload, options)
      const called = collectNested([privateExecutionResult.entrypoint], (call) => [
        call.publicInputs.callContext.contractAddress.toString(),
      ])
      expect(called).toContain(depositAuth.address.toString())
      expect(called).not.toContain(user.getAddress().toString())

      const signatures = auth.signatures
      const { receipt } = await wallet.sendTx(payload, options)
      expect(auth.signatures).toBe(signatures)

      const { l1ChainId, rollupVersion } = await node.getNodeInfo()
      const leaf = authorizationLeaf(
        {
          depositAuth: depositAuth.address,
          l1Portal: PORTAL,
          l1ChainId: BigInt(l1ChainId),
          rollupVersion: BigInt(rollupVersion),
        },
        authorization,
      )
      const effect = await node.getTxEffect(receipt.txHash)
      expect(effect?.data.l2ToL1Msgs.map(String)).toContain(leaf.toString())
    },
    TIMEOUT,
  )
})
