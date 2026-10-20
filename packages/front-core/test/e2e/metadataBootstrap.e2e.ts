import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { BroadcasterContract, getBroadcasterArtifact } from "@obsidion/sdk"
import {
  CLAIM_FPC_MAX_BATCH_DA_GAS,
  CLAIM_FPC_MAX_BATCH_L2_GAS,
} from "@obsidion/core/constants"
import {
  encodeExecutorCall,
  OxidePortalAbi,
  setResolverOperator,
} from "@oxide/l1-contracts"
import {
  computeL1OperationId,
  L1OperationCondition,
  type BroadcastL1Operation,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
import { buildPlainExecutorCall } from "@oxide/oxide-lib/plain_withdrawal_executor.js"
import {
  encodeFunctionData,
  getContractAddress,
  keccak256,
  toBytes,
  toHex,
  type Hex,
} from "viem"
import { prepareMetadataUpdate } from "../../../sdk/src/services/metadataMigration.js"
import {
  claimFpcIdentitySubscribed,
  prepareMigrationBootstrap,
} from "../../../sdk/src/services/migrationBootstrap.js"
import { SipaSelfResolver } from "../../../sdk/src/services/sipaSelfResolve.js"
import { deriveStealthKey, selfSipaResolverKeys } from "../../src/oxide/oxideAccountKeys"
import { EcdsaK256AlphaAuthProvider } from "../../../sdk/src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import type { OxideTokenSandbox } from "../../../sdk/test/utils/oxideTokenSandbox.js"
import {
  byAnyEntry,
  classWitnessFor,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTRATION_BROADCAST,
} from "../../../sdk/test/utils/claimFpcFixture.js"
import { withClaimFpcGasCapture } from "../../../sdk/test/utils/claimFpcGasRecorder.js"
import {
  deployMigrationSweep,
  METADATA_DOMAIN_KEY,
  metadataConsent,
  migrationDestination,
  registerMigrationIdentity,
  setupMigrationSandbox,
} from "./metadataMigration/fixture"
import { MigrationRelayer } from "./metadataMigration/migrationRelayer"

/**
 * The bootstrap batch a funded metadata migration sends, against a real ClaimFPC and Oxide's relayer: the
 * consent verifies through the registered account's ERC-1271, the batch fits the FPC's caps, and the relayer
 * discovers both broadcast operations through the node and keeps them across a restart.
 *
 * Needs `aztec start --local-network` and the sandbox relayer runtime (`pnpm build` in
 * packages/tooling/sandbox-env/oxide-relayer); run via `pnpm test:e2e:metadata-bootstrap`.
 */

describe("metadata bootstrap: actual ClaimFPC batch and persistent discovery", () => {
  let sandbox: OxideTokenSandbox
  let sweep: Awaited<ReturnType<typeof deployMigrationSweep>>
  let relayer: MigrationRelayer | undefined
  beforeAll(async () => {
    sandbox = await setupMigrationSandbox()
    sweep = await deployMigrationSweep(sandbox)
  })
  afterAll(async () => {
    await relayer?.stop()
    await sandbox?.wallet.stop()
  })

  it.each(["bootstrap", "passkey"] as const)(
    "retains both operations signed with %s after restart",
    async (authority) => {
      const { wallet, node, accounts, sponsoredFeePaymentMethod, oxideStack } = sandbox
      const { publicClient, relayerWallet, l1Deployment: d } = oxideStack
      const admin = accounts[0]!
      const auth = new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer())
      const user = await wallet.createObsidionAccount(Fr.random(), auth)
      const broadcasterAddress = sandbox.withdrawal.tuple!.l2Broadcaster!
      const broadcaster = BroadcasterContract.at(
        AztecAddress.fromStringUnsafe(broadcasterAddress),
        await getBroadcasterArtifact(),
        wallet,
      )
      const resolver = new SipaSelfResolver(selfSipaResolverKeys(new Fr(123456n)))
      await setResolverOperator(relayerWallet, publicClient, d.accountMetadataRegistry, {
        publicKey: deriveStealthKey(new Fr(654321n)).publicKey,
        l2Address: admin.getAddress().toString() as Hex,
        url: "http://localhost:9999",
        forwardingTable: d.forwardingTable,
      })
      const bootstrapKey = toHex(Fr.random().toBigInt(), { size: 32 })
      const nameHash = keccak256(toBytes(`metadata-${authority}-${Date.now()}`))
      const oldRecord = {
        l2Address: admin.getAddress().toString() as Hex,
        rollupVersion: sandbox.rollupVersion,
        publicKey: resolver.userPublicKey,
        resolverOperator: relayerWallet.account!.address,
      }
      const { owner, bootstrap } = await registerMigrationIdentity(sandbox, {
        bootstrapKey,
        nameHash,
        record: oldRecord,
      })
      const deployedIdentity = {
        nameRegistry: d.nameRegistry,
        accountFactory: d.accountFactory!,
        accountImplementation: getContractAddress({ from: d.accountFactory!, nonce: 1n }),
        domainOwnerKey: METADATA_DOMAIN_KEY,
      }
      const fpc = await setupClaimFPC(
        wallet,
        admin,
        sponsoredFeePaymentMethod,
        await makeTestClaimFpcConfig(
          [
            {
              name: TEST_RAIL_REGISTRATION_BROADCAST,
              gate: "nameClaim",
              entries: [byAnyEntry()],
              maxTx: 1,
              refillPeriodSeconds: 0n,
            },
            openRailSpec({ gate: "registration", maxTx: 10 }),
          ],
          { namePortalAddress: d.namePortal, deployedIdentity },
        ),
      )
      const rail = fixtureRail(fpc, TEST_RAIL_REGISTRATION_BROADCAST)
      const { witness } = await makeNameClaimWitness(
        user.getAddress(),
        toBytes(nameHash),
        bootstrapKey,
        deployedIdentity,
      )
      const signConsent = await metadataConsent(sandbox, owner, bootstrap, authority)
      const resolution = await resolver.resolve(
        user.getAddress(),
        1,
        authority === "bootstrap" ? 1 : 2,
        EthAddress.fromString(owner),
      )
      const destination = migrationDestination(sandbox, sweep)
      const metadata = await prepareMetadataUpdate({
        client: publicClient,
        owner,
        destination,
        record: { ...oldRecord, l2Address: user.getAddress().toString() as Hex },
        fpc: fpc.fpcAddress.toString() as Hex,
        recipientCommitment: resolution.recipientHash.toString() as Hex,
        recoveryCommitment: resolution.recoveryCommitment.toString() as Hex,
        signConsent,
      })
      // Measures representative refund bytes; refund settlement is a separate integration case.
      const executorCall = buildPlainExecutorCall({
        executor: EthAddress.fromString(d.plainWithdrawalExecutor),
        recipient: EthAddress.fromString(metadata.sipa),
        relayerTip: 10n ** 17n,
        tipRecipient: EthAddress.fromString(sweep.operationExecutor),
      })
      const refund: BroadcastL1Operation = {
        target: EthAddress.fromString(d.tokenPortal),
        payoutToken: EthAddress.fromString(d.testToken),
        calldata: Buffer.from(
          encodeFunctionData({
            abi: OxidePortalAbi,
            functionName: "refundFrozenNotes",
            args: [
              {
                ...encodeExecutorCall(executorCall),
                amount: 2n * 10n ** 18n,
                nullifiers: Array.from({ length: 10 }, () => Fr.random().toString() as Hex),
                proof: `0x${"a7".repeat(9000)}`,
                teeSignature: `0x${"11".repeat(65)}`,
              },
            ],
          } as never).slice(2),
          "hex",
        ),
        condition: L1OperationCondition.immediate(),
      }
      const prepared = await prepareMigrationBootstrap({
        client: publicClient,
        wallet,
        metadata,
        token: sandbox.tokenContract,
        broadcaster,
        messageSecret: resolution.messageSecret,
        refund,
        sponsorship: { kind: "bootstrap", gate: nameClaimGate(witness) },
        fpc: {
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: rail.railId,
          policy: rail.policy,
          user: user.getAddress(),
          classWitnesses: [await classWitnessFor(await user.getContractInstance())],
        },
      })
      const ids = [computeL1OperationId(refund), computeL1OperationId(prepared.metadataOperation)]
      await relayer?.stop()
      relayer = await MigrationRelayer.start({
        deployment: {
          label: "destination",
          portal: d.tokenPortal,
          l2Token: sandbox.tokenContract.address.toString(),
          token: d.testToken,
          rollupVersion: sandbox.rollupVersion,
          nameRegistry: d.nameRegistry,
          accountMetadataRegistry: d.accountMetadataRegistry,
          sipaFactory: d.sipaFactory,
          l2Broadcaster: broadcasterAddress,
          plainWithdrawalExecutor: d.plainWithdrawalExecutor,
          ...sweep,
        },
        watch: ids,
        // Discovery only: the refund carries representative bytes, not an executable proof.
        disableSubmission: true,
      })
      let gas: { daGas: number; l2Gas: number } | undefined
      await wallet.sendTx(
        prepared.payload,
        withClaimFpcGasCapture(prepared.payload, prepared.sendOptions, (measured) => {
          gas = measured
        }),
      )
      console.log(
        "METADATA_BOOTSTRAP_MEASUREMENT",
        JSON.stringify({ authority, ...prepared.metrics, gas }),
      )
      expect(prepared.metrics.topLevelCalls).toBe(3)
      expect(gas!.daGas).toBeLessThanOrEqual(CLAIM_FPC_MAX_BATCH_DA_GAS)
      expect(gas!.l2Gas).toBeLessThanOrEqual(CLAIM_FPC_MAX_BATCH_L2_GAS)
      expect(await claimFpcIdentitySubscribed(node, fpc.fpcAddress, owner, rail.railId)).toBe(true)
      const discovered = await relayer.until((s) =>
        ids.every((id) => s.operations?.[id]) ? s.operations : undefined,
      )
      // The metadata sweep waits for funds at its SIPA.
      expect(discovered[ids[1]!]!.status).toBe("waiting")
      await relayer.restart()
      const stored = await relayer.stored()
      expect(Object.keys(stored).sort()).toEqual([...ids].sort())
      expect(stored[ids[1]!]!.status).toBe("waiting")
      await expect(wallet.sendTx(prepared.payload, prepared.sendOptions)).rejects.toThrow()
    },
  )
})
