import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM, type BaseAccount } from "@aztec-labs/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createLogger } from "@aztec-labs/foundation/log"
import { L1FeeJuicePortalManager } from "@aztec-labs/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { createEthereumChain } from "@aztec-labs/ethereum/chain"
import { FeeJuicePortalAbi } from "@aztec-foundation/l1-artifacts/FeeJuicePortalAbi"
import { computeSecretHash } from "@aztec-labs/stdlib/hash"
import { computeFeePayerBalanceStorageSlot } from "@aztec-labs/protocol-contracts/fee-juice"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { getContract, parseEventLogs, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { ClaimFPCContract, claimFpcRefuelGas } from "@obsidion/contracts"
import { L1_RPC_URL as CORE_L1_RPC_URL } from "@obsidion/core/constants"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import {
  claimFpcRefuelFee,
  claimFpcRefuelFees,
  claimFpcRefuelMaxFee,
  type ClaimFpcMeasuredTx,
} from "../../src/feePaymentMethod/index.js"
import type { PayloadFinalizer } from "../../src/obsidion/stagedExecution.js"
import { FpcRefuelService } from "../../src/services/claimFpc/FpcRefuelService.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { getBlockBaseMaxFees, waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { L1_CHAIN_ID } from "../../src/utils/constants.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import {
  TEST_CLAIM_FPC_PASSWORD,
  type ClaimFPCFixture,
  makeTestClaimFpcConfig,
  openRailSpec,
  setupClaimFPC,
} from "../utils/claimFpc/claimFpcFixture.js"
import {
  withClaimFpcGasCapture,
  withClaimFpcGasRecord,
} from "../utils/claimFpc/claimFpcGasRecorder.js"

describe("ClaimFPC: configure gate + skim refuel (e2e)", () => {
  let wallet: ObsidionWalletTest
  let admin: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let fpc: ClaimFPCFixture
  let fpcContract: ClaimFPCContract
  let l1Client: ReturnType<typeof createExtendedL1Client>
  let config: Awaited<ReturnType<typeof makeTestClaimFpcConfig>>["config"]

  beforeAll(async () => {
    const setup = await setupTest()
    wallet = setup.wallet
    admin = setup.accounts[0]!
    sponsoredFeePaymentMethod = setup.sponsoredFeePaymentMethod

    const deploymentConfig = await makeTestClaimFpcConfig([openRailSpec()])
    config = deploymentConfig.config
    fpc = await setupClaimFPC(wallet, admin, sponsoredFeePaymentMethod, deploymentConfig)
    fpcContract = ClaimFPCContract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet)

    const hdAccount = privateKeyToAccount(generatePrivateKey())
    l1Client = createExtendedL1Client(
      [CORE_L1_RPC_URL.LOCAL],
      hdAccount,
      createEthereumChain([CORE_L1_RPC_URL.LOCAL], L1_CHAIN_ID.LOCAL).chainInfo,
    )
    await l1Client.request({
      method: "anvil_setBalance",
      params: [hdAccount.address, `0x${(10n ** 20n).toString(16)}`],
    } as never)
  }, TIMEOUT)

  async function feeJuiceBalance(owner: AztecAddress): Promise<bigint> {
    const { feeJuice } = await wallet.node.getProtocolContractAddresses()
    const slot = await computeFeePayerBalanceStorageSlot(owner)
    return (await wallet.node.getPublicStorageAt("latest", feeJuice, slot)).toBigInt()
  }

  async function depositSkim(
    part?: bigint,
  ): Promise<{ amount: bigint; leafIndex: bigint; messageHash: Fr }> {
    const portalManager = await L1FeeJuicePortalManager.new(
      wallet.node,
      l1Client,
      createLogger("FeeJuiceRefuelTest"),
    )
    const tokenManager = portalManager.getTokenManager()
    const amount = part ?? (await tokenManager.getMintAmount())
    await tokenManager.mint(l1Client.account.address)

    const portalAddress = (await wallet.node.getNodeInfo()).l1ContractAddresses
      .feeJuicePortalAddress
    await tokenManager.approve(amount, portalAddress.toString() as Hex, "FeeJuice Portal")

    const portal = getContract({
      address: portalAddress.toString() as Hex,
      abi: FeeJuicePortalAbi,
      client: l1Client,
    })
    const secretHash = await computeSecretHash(config.claim_secret)
    const txHash = await portal.write.depositToAztecPublic([
      fpc.fpcAddress.toString() as Hex,
      amount,
      secretHash.toString() as Hex,
    ])
    const receipt = await l1Client.waitForTransactionReceipt({ hash: txHash })
    const [event] = parseEventLogs({
      abi: FeeJuicePortalAbi,
      logs: receipt.logs,
      eventName: "DepositToAztecPublic",
    })
    if (!event) throw new Error("DepositToAztecPublic event not found")

    const messageHash = Fr.fromHexString(event.args.key)
    await waitForSandboxL1ToL2Message(wallet.node, messageHash, { timeoutSeconds: 120 })
    return { amount, leafIndex: event.args.index, messageHash }
  }

  async function balanceAfterClaim(before: bigint): Promise<bigint> {
    let after = before
    const deadline = Date.now() + 120_000
    while (after <= before && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      after = await feeJuiceBalance(fpc.fpcAddress)
    }
    return after
  }

  async function held(nullifier: Fr): Promise<boolean> {
    const [leaf] = await wallet.node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
      nullifier,
    ])
    return leaf !== undefined
  }

  it(
    "rejects configure with a wrong password",
    async () => {
      await expect(
        fpcContract.methods
          .configure("wrong-password", config)
          .send({ from: admin.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } }),
      ).rejects.toThrow(/invalid configure password/)
    },
    TIMEOUT,
  )

  it(
    "rejects a second configure (one-shot)",
    async () => {
      expect(
        (await fpcContract.methods.is_configured().simulate({ from: admin.getAddress() })).result,
      ).toBe(true)
      await expect(
        fpcContract.methods
          .configure(TEST_CLAIM_FPC_PASSWORD, config)
          .send({ from: admin.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } }),
      ).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "refuel claims a portal deposit and the claimed juice pays for the claim",
    async () => {
      const { amount, leafIndex } = await depositSkim()
      const before = await feeJuiceBalance(fpc.fpcAddress)

      const requested = await Contract.at(fpc.fpcAddress, fpc.fpcArtifact, wallet).methods.refuel!(
        amount,
        leafIndex,
      ).request()
      const payload = new ExecutionPayload(
        requested.calls,
        requested.authWitnesses,
        requested.capsules,
        requested.extraHashedArgs,
        fpc.fpcAddress,
      )
      let simulated: ClaimFpcMeasuredTx | undefined
      const baseOpts: {
        from: typeof NO_FROM
        fee: ReturnType<typeof claimFpcRefuelFee>
        finalize?: PayloadFinalizer
      } = {
        from: NO_FROM,
        fee: claimFpcRefuelFee(
          (
            await new FpcRefuelService(wallet, wallet.node).refuelConfig({
              address: fpc.fpcAddress,
              artifact: fpc.fpcArtifact,
            })
          ).maxFeesPerGas,
        ),
      }
      const sent = await wallet.sendTx(
        payload,
        withClaimFpcGasCapture(
          payload,
          withClaimFpcGasRecord("refuel", payload, baseOpts),
          (gas) => {
            simulated = gas
          },
        ),
      )
      expect(simulated).toEqual(claimFpcRefuelGas())

      const txHash = (sent as { receipt: { txHash: TxHash } }).receipt.txHash
      const effect = await wallet.node.getTxEffect(txHash)
      expect(effect, "refuel tx effect not indexed").toBeDefined()
      const { nullifiers, noteHashes, privateLogs, publicDataWrites, l2ToL1Msgs } = effect!.data
      expect({
        nullifiers: nullifiers.length,
        noteHashes: noteHashes.length,
        privateLogs: privateLogs.length,
        publicDataWrites: publicDataWrites.length,
        l2ToL1Msgs: l2ToL1Msgs.length,
      }).toEqual({
        nullifiers: 2,
        noteHashes: 0,
        privateLogs: 0,
        publicDataWrites: 1,
        l2ToL1Msgs: 0,
      })

      const after = await feeJuiceBalance(fpc.fpcAddress)
      const credited = after - before
      const refuelGas = claimFpcRefuelGas()
      const maxRefuelFee =
        BigInt(refuelGas.daGas) * config.max_fee_per_da_gas +
        BigInt(refuelGas.l2Gas) * config.max_fee_per_l2_gas
      expect(credited).toBeGreaterThan(0n)
      expect(credited).toBeGreaterThanOrEqual(amount - maxRefuelFee)
      expect(credited).toBeLessThanOrEqual(amount)
    },
    TIMEOUT,
  )

  it(
    "the service claims a deposit, and the chain then holds the claim nullifier it names",
    async () => {
      const { amount, leafIndex, messageHash } = await depositSkim()
      const target = { address: fpc.fpcAddress, artifact: fpc.fpcArtifact }
      const service = new FpcRefuelService(wallet, wallet.node)
      const { claimSecret, maxFeesPerGas } = await service.refuelConfig(target)
      const [nullifier] = await service.claimNullifiers(claimSecret, [messageHash])
      expect(await held(nullifier!)).toBe(false)
      const before = await feeJuiceBalance(fpc.fpcAddress)

      await service.refuel(target, { amount, leafIndex, maxFeesPerGas })

      const after = await balanceAfterClaim(before)
      expect(after).toBeGreaterThan(before)
      expect(after - before).toBeLessThanOrEqual(amount)
      expect(await service.feeJuiceBalance(fpc.fpcAddress)).toBe(after)
      expect(await held(nullifier!)).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "the service claims a deposit too small for the FPC's fee-per-gas, at the fee the deposit can pay",
    async () => {
      const target = { address: fpc.fpcAddress, artifact: fpc.fpcArtifact }
      const service = new FpcRefuelService(wallet, wallet.node)
      const { maxFeesPerGas: fpcFees } = await service.refuelConfig(target)
      const { amount, leafIndex } = await depositSkim(claimFpcRefuelMaxFee(fpcFees) / 2n)
      const maxFeesPerGas = claimFpcRefuelFees(
        amount,
        fpcFees,
        await getBlockBaseMaxFees(wallet.node),
      )
      expect(maxFeesPerGas, "the sandbox base fee is too high for this deposit").toBeDefined()
      const before = await feeJuiceBalance(fpc.fpcAddress)

      await service.refuel(target, { amount, leafIndex, maxFeesPerGas: maxFeesPerGas! })

      const after = await balanceAfterClaim(before)
      expect(after).toBeGreaterThan(before)
      expect(after - before).toBeLessThanOrEqual(amount)
    },
    TIMEOUT,
  )
})
