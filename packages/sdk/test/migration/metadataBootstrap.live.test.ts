import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { mkdtemp, readFile, writeFile, unlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { EpochNumber } from "@aztec/foundation/branded-types"
import {
  SIPABroadcasterContract,
  getHardcodedArtifact,
  getSipaBroadcasterArtifact,
} from "@obsidion/contracts"
import {
  DEFAULT_CONTRACTS,
  CLAIM_FPC_MAX_BATCH_DA_GAS,
  CLAIM_FPC_MAX_BATCH_L2_GAS,
} from "@obsidion/core/constants"
import { p256 } from "@noble/curves/p256"
import { getContractAddress, keccak256, toBytes, toHex, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import {
  encodeAddAuthKey,
  encodeProcessWithdrawalsOperation,
  setResolverOperator,
} from "@oxide/l1-contracts"
import { prepareMetadataUpdate } from "../../src/services/metadataMigration.js"
import {
  prepareMigrationBootstrap,
  claimFpcIdentitySubscribed,
} from "../../src/services/migrationBootstrap.js"
import { SipaSelfResolver } from "../../src/services/sipaSelfResolve.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import {
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/index.js"
import { signMetadataConsent } from "../../../front-core/src/oxide/metadataConsent.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxideTokenSandbox.js"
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
} from "../utils/claimFpcFixture.js"
import { withClaimFpcGasCapture } from "../utils/claimFpcGasRecorder.js"
import { METADATA_DOMAIN_KEY, registerMigrationIdentity } from "./metadataMigrationFixture.js"

const RUN = process.env.METADATA_MIGRATION_E2E === "1"
const TIMEOUT = 900_000
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest()

async function waitFor<T>(read: () => Promise<T | undefined>, timeout = 60_000): Promise<T> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const result = await read()
    if (result !== undefined) return result
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error("Timed out waiting for relayer discovery")
}

describe.skipIf(!RUN)("metadata bootstrap: actual ClaimFPC batch and persistent discovery", () => {
  let sandbox: OxideTokenSandbox
  let worker: ChildProcess | undefined
  beforeAll(async () => {
    const domainOwner = privateKeyToAccount(METADATA_DOMAIN_KEY).address
    sandbox = await setupOxideTokenSandbox({
      registration: {
        domainOwner,
        feeBeneficiary: domainOwner,
        registrationMin: 0n,
        registrationFee: 5n * 10n ** 17n,
      },
    })
  }, TIMEOUT)
  afterAll(async () => {
    worker?.kill("SIGTERM")
    await sandbox?.wallet.stop()
  })

  it.each(["bootstrap", "passkey"] as const)(
    "retains both instructions signed with %s after restart",
    async (authority) => {
      const { wallet, node, accounts, sponsoredFeePaymentMethod, oxideStack } = sandbox
      const { publicClient, relayerWallet, l1Deployment: d } = oxideStack
      const admin = accounts[0]!
      const auth = new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer())
      const user = await wallet.createObsidionAccount(Fr.random(), auth)
      const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
      const account = Contract.at(user.getAddress(), artifact, wallet)
      const broadcasterArtifact = await getSipaBroadcasterArtifact()
      const { contract: broadcaster } = await SIPABroadcasterContract.deploy(
        wallet,
        broadcasterArtifact,
      ).send({
        from: admin.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      })
      const resolver = new SipaSelfResolver(
        123456n,
        new SipaSelfResolver(654321n, { x: 1n, y: 2n }).userPublicKey,
      )
      const resolution = await resolver.resolve(
        user.getAddress(),
        1,
        authority === "bootstrap" ? 1 : 2,
      )
      await setResolverOperator(relayerWallet, publicClient, d.accountMetadataRegistry, {
        publicKey: resolver.resolverPublicKey,
        l2Address: admin.getAddress().toString() as Hex,
        url: "http://localhost:9999",
        // Historical field name: the deployed wallet and relayer key resolver scope by Pool.
        oxidePortal: d.pool,
      })
      const bootstrapKey = toHex(Fr.random().toBigInt(), { size: 32 })
      const nameHash = keccak256(toBytes(`metadata-${authority}-${Date.now()}`))
      const oldRecord = {
        l2Address: admin.getAddress().toString() as Hex,
        rollupVersion: BigInt(sandbox.rollupVersion),
        publicKey: resolver.userPublicKey,
        resolverOperator: relayerWallet.account!.address,
      }
      const { owner, bootstrap } = await registerMigrationIdentity(sandbox, {
        bootstrapKey,
        nameHash,
        record: oldRecord,
        recipientCommitment: resolution.recipientHash.toString() as Hex,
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
      const [pubX, pubY] = await auth.getPubkeys()
      const setupCall = (
        await account.methods.entrypoint_setup_intents_only!(
          padIntentHashes([]),
          Array.from(pubX),
          Array.from(pubY),
        ).request()
      ).calls[0]!
      const passkeyScalar = 987654321n
      const point = p256.ProjectivePoint.BASE.multiply(passkeyScalar).toAffine()
      const publicKey = { qx: toHex(point.x, { size: 32 }), qy: toHex(point.y, { size: 32 }) }
      if (authority === "passkey") {
        // Fixture installation only: the consent itself goes through the real ERC-1271 verifier.
        await publicClient.request({
          method: "anvil_impersonateAccount" as never,
          params: [owner] as never,
        })
        await publicClient.request({
          method: "anvil_setBalance" as never,
          params: [owner, "0x1000000000000000000"] as never,
        })
        const hash = await relayerWallet.sendTransaction({
          account: owner,
          chain: relayerWallet.chain,
          to: owner,
          data: encodeAddAuthKey(publicKey, "0x"),
        })
        expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe("success")
        await publicClient.request({
          method: "anvil_stopImpersonatingAccount" as never,
          params: [owner] as never,
        })
      }
      const metadata = await prepareMetadataUpdate({
        client: publicClient,
        owner,
        destination: {
          chainId: BigInt(await publicClient.getChainId()),
          rollupVersion: BigInt(sandbox.rollupVersion),
          nameRegistry: d.nameRegistry,
          metadataRegistry: d.accountMetadataRegistry,
          controller: d.registrationController!,
          factory: d.sipaFactory,
          pool: d.pool,
          implementation: d.updateMetadataSIPAImplementation,
          namePortal: d.namePortal!,
        },
        record: { ...oldRecord, l2Address: user.getAddress().toString() as Hex },
        fpc: fpc.fpcAddress.toString() as Hex,
        recipientCommitment: resolution.recipientHash.toString() as Hex,
        recoveryAddress: resolution.recoveryAddress.toString(),
        signConsent: (digest) =>
          signMetadataConsent(
            {
              client: publicClient,
              owner,
              bootstrap,
              passkey: {
                publicKey,
                signChallenge: async (challenge) => {
                  const clientDataJSON = JSON.stringify({
                    type: "webauthn.get",
                    challenge: Buffer.from(challenge.slice(2), "hex").toString("base64url"),
                    origin: "https://wallet.example",
                  })
                  const authenticatorData = Buffer.concat([
                    sha(Buffer.from("wallet.example")),
                    Buffer.from([5, 0, 0, 0, 1]),
                  ])
                  const signature = p256
                    .sign(
                      sha(Buffer.concat([authenticatorData, sha(Buffer.from(clientDataJSON))])),
                      passkeyScalar,
                    )
                    .toCompactHex()
                  return {
                    signature: `0x${signature}`,
                    webauthn: {
                      authenticatorData: toHex(authenticatorData),
                      clientDataJSON,
                      challengeIndex: clientDataJSON.indexOf('"challenge"'),
                      typeIndex: clientDataJSON.indexOf('"type"'),
                    },
                  }
                },
              },
            },
            digest,
          ),
      })
      // Measures/refetches representative refund bytes; full proof settlement is a separate integration case.
      const refund = encodeProcessWithdrawalsOperation({
        pool: d.pool,
        portal: d.tokenPortal,
        payoutToken: d.testToken,
        subsidyManager: d.pool,
        withdrawals: [
          {
            processData: `0x${"a7".repeat(9000)}`,
            subsidyContext: {
              operationSelector: "0x11223344",
              epochNumber: EpochNumber(0),
              messageLeafIndex: 0n,
              pathLength: 0n,
              tip: 0n,
              policyData: "0x",
            },
          },
        ],
      })
      const prepared = await prepareMigrationBootstrap({
        client: publicClient,
        wallet,
        metadata,
        broadcaster,
        messageSecret: resolution.messageSecret,
        refund,
        setupCalls: [setupCall],
        sponsorship: { kind: "bootstrap", gate: nameClaimGate(witness) },
        fpc: {
          fpcAddress: fpc.fpcAddress,
          fpcArtifact: fpc.fpcArtifact,
          railId: rail.railId,
          policy: rail.policy,
          user: user.getAddress(),
          classWitnesses: [await classWitnessFor(await user.getContractInstance())],
          intentHashes: [],
          combinedAuthWitness: await auth.createAuthWit(await computeIntentsOnlySignatureHash([])),
        },
      })
      const dir = await mkdtemp(join(tmpdir(), "wallet-metadata-discovery-"))
      const configPath = join(dir, "config.json")
      const statusPath = join(dir, "status.json")
      await writeFile(
        configPath,
        JSON.stringify({
          runtime: resolve("../backend/oxide-relayer/runtime"),
          nodeUrl: process.env.AZTEC_NODE_URL ?? "http://localhost:8080",
          l1Url: "http://localhost:8545",
          chainId: 31337,
          registry: d.nameRegistry,
          metadataRegistry: d.accountMetadataRegistry,
          factory: d.sipaFactory,
          pool: d.pool,
          portal: d.tokenPortal,
          l2Token: sandbox.tokenContract.address.toString(),
          broadcaster: broadcaster.address.toString(),
          rollupVersion: sandbox.rollupVersion.toString(),
          database: join(dir, "state.sqlite"),
          status: statusPath,
        }),
      )
      const status = async () => {
        if (worker?.exitCode != null) throw new Error(`Discovery worker exited: ${worker.exitCode}`)
        return JSON.parse(await readFile(statusPath, "utf8").catch(() => "{}"))
      }
      const start = () =>
        spawn(process.execPath, [resolve("test/migration/discoveryWorker.mjs"), configPath], {
          stdio: "inherit",
        })
      worker = start()
      await waitFor(async () => (await status()).ready || undefined)
      let gas: { daGas: number; l2Gas: number } | undefined
      const receipt = await wallet.sendTx(
        prepared.payload,
        withClaimFpcGasCapture(prepared.payload, prepared.sendOptions, (measured) => {
          gas = measured
        }),
      )
      expect(receipt).toBeDefined()
      console.log(
        "METADATA_BOOTSTRAP_MEASUREMENT",
        JSON.stringify({ authority, ...prepared.metrics, gas }),
      )
      expect(prepared.metrics.topLevelCalls).toBe(3)
      expect(gas!.daGas).toBeLessThanOrEqual(CLAIM_FPC_MAX_BATCH_DA_GAS)
      expect(gas!.l2Gas).toBeLessThanOrEqual(CLAIM_FPC_MAX_BATCH_L2_GAS)
      expect(await claimFpcIdentitySubscribed(node, fpc.fpcAddress, owner, rail.railId)).toBe(true)
      const discovered = await waitFor(async () => {
        const s = await status()
        return s.sipas?.length === 1 && s.operations?.length === 1 ? s : undefined
      })
      expect(discovered.sipas[0].address.toLowerCase()).toBe(metadata.sipa.toLowerCase())
      expect(discovered.operations[0].calldata).toBe(refund.calldata.slice(2))
      worker.kill("SIGTERM")
      await new Promise((resolve) => worker!.once("exit", resolve))
      await unlink(statusPath)
      worker = start()
      const restored = await waitFor(async () => {
        const s = await status()
        return s.sipas?.length === 1 && s.operations?.length === 1 ? s : undefined
      })
      expect(restored).toEqual(discovered)
      worker.kill("SIGTERM")
      await new Promise((resolve) => worker!.once("exit", resolve))
      worker = undefined
      await expect(wallet.sendTx(prepared.payload, prepared.sendOptions)).rejects.toThrow()
    },
    TIMEOUT,
  )
})
