import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { BroadcasterContract, getBroadcasterArtifact } from "@obsidion/sdk"
import { CLAIM_FPC_MAX_BATCH_DA_GAS, CLAIM_FPC_MAX_BATCH_L2_GAS } from "@obsidion/core/constants"
import {
  readMetadataStateHash,
  setResolverOperator,
  userRecordStateHash,
} from "@oxide/l1-contracts"
import { readRecordUpdateResult } from "@oxide/oxide-client/record_update.js"
import { computeL1OperationId } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { getContractAddress, keccak256, toBytes, toHex, type Hex } from "viem"
import { prepareRecordUpdate } from "../../../sdk/src/services/metadataMigration.js"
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
  migrationDestination,
  recordUpdateSigner,
  registerMigrationIdentity,
  setupMigrationSandbox,
  userOperationCost,
} from "./metadataMigration/fixture"
import { MigrationRelayer } from "./metadataMigration/migrationRelayer"

/**
 * The bootstrap transaction of an upgrade, against a real ClaimFPC and Oxide's relayer: the account's passkey signs
 * one zero-fee record update, the batch fits the FPC's caps, the relayer keeps the operation across a restart and
 * runs it through the EntryPoint with no payout from an account that holds nothing, and the record holds.
 *
 * Needs `aztec start --local-network` and the sandbox relayer runtime (`pnpm build` in
 * packages/tooling/sandbox-env/oxide-relayer); run via `pnpm test:e2e:metadata-bootstrap`.
 */

async function poll<T>(read: () => Promise<T | undefined>, timeout = 300_000): Promise<T> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await read()
    if (value !== undefined) return value
    await new Promise((done) => setTimeout(done, 1_000))
  }
  throw new Error("Timed out waiting for the record update")
}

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

  it("runs the passkey-signed record update after a restart", async () => {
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
      oxidePortal: d.forwardingTable,
    })
    const bootstrapKey = toHex(Fr.random().toBigInt(), { size: 32 })
    const nameHash = keccak256(toBytes(`metadata-record-${Date.now()}`))
    const oldRecord = {
      l2Address: admin.getAddress().toString() as Hex,
      rollupVersion: sandbox.rollupVersion,
      publicKey: resolver.userPublicKey,
      resolverOperator: relayerWallet.account!.address,
    }
    const { owner } = await registerMigrationIdentity(sandbox, {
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
    const signer = await recordUpdateSigner(sandbox, owner)
    const destination = migrationDestination(sandbox, sweep)
    const record = { ...oldRecord, l2Address: user.getAddress().toString() as Hex }
    const recordUpdate = await prepareRecordUpdate({
      client: publicClient,
      owner,
      destination,
      record,
      fpc: fpc.fpcAddress,
      passkey: signer.passkey,
      sign: signer.sign,
    })
    const prepared = await prepareMigrationBootstrap({
      wallet,
      recordUpdate,
      broadcaster,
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
    const id = computeL1OperationId(recordUpdate.operation)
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
      watch: [id],
      // The profit floor holds the zero-payout update until the relayer restarts without it.
      allowUnprofitable: false,
    })
    const fromBlock = await publicClient.getBlockNumber()
    let gas: { daGas: number; l2Gas: number } | undefined
    await wallet.sendTx(
      prepared.payload,
      withClaimFpcGasCapture(prepared.payload, prepared.sendOptions, (measured) => {
        gas = measured
      }),
    )
    console.log("METADATA_BOOTSTRAP_MEASUREMENT", JSON.stringify({ ...prepared.metrics, gas }))
    expect(prepared.metrics.topLevelCalls).toBe(1)
    expect(gas!.daGas).toBeLessThanOrEqual(CLAIM_FPC_MAX_BATCH_DA_GAS)
    expect(gas!.l2Gas).toBeLessThanOrEqual(CLAIM_FPC_MAX_BATCH_L2_GAS)
    expect(await claimFpcIdentitySubscribed(node, fpc.fpcAddress, owner, rail.railId)).toBe(true)
    await relayer.until((s) => (s.operations?.[id] ? s.operations : undefined))
    expect(
      await readRecordUpdateResult(publicClient, recordUpdate.update, { fromBlock }),
    ).toMatchObject({ status: "not-run", nonceUsed: false })
    await relayer.restart({ allowUnprofitable: true })
    expect(Object.keys(await relayer.stored())).toContain(id)
    const result = await poll(async () => {
      const read = await readRecordUpdateResult(publicClient, recordUpdate.update, { fromBlock })
      return read.status === "not-run" ? undefined : read
    })
    expect(result).toMatchObject({ status: "succeeded", recordHeld: true })
    expect(await userOperationCost(sandbox, recordUpdate.update.userOpHash, fromBlock)).toBe(0n)
    expect(await readMetadataStateHash(publicClient, destination.controller, owner)).toBe(
      userRecordStateHash(record),
    )
    await expect(wallet.sendTx(prepared.payload, prepared.sendOptions)).rejects.toThrow()
  })
})
