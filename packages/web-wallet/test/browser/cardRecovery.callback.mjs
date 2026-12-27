import assert from "node:assert/strict"
import { pathToFileURL } from "node:url"
import { resolve } from "node:path"
import { waitForTx } from "@aztec-labs/aztec.js/node"
import { TxHash } from "@aztec-labs/aztec.js/tx"
import { decodeCardFastWithdrawal } from "@obsidion/sdk/card"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { SerializableContractInstancePreimage } from "@aztec-labs/stdlib/contract"
import { contractArtifactToBuffer } from "@aztec-labs/stdlib/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { openCardRecoveryBrowser } from "./cardRecovery.browser.mjs"
import { installCardRecoverySigner } from "./cardRecovery.signer.ts"
import { readOxideTokenImmutables } from "@obsidion/sdk"
import { withCardRecoveryCleanup } from "./cardRecovery.cleanup.ts"

// Test transport only. Callers supply local fixture keys explicitly. Never pass production account material.
export function encodeCardRecoveryFixture(value) {
  if (typeof value === "bigint") return { fixtureType: "bigint", value: value.toString() }
  if (value instanceof Uint8Array)
    return { fixtureType: "bytes", value: Buffer.from(value).toString("base64") }
  for (const [fixtureType, Type] of [
    ["Fr", Fr],
    ["AztecAddress", AztecAddress],
    ["EthAddress", EthAddress],
  ])
    if (value instanceof Type || value?.constructor?.name === Type.name) {
      // The live fixture uses a separate installed SDK copy. Normalize through the public serializer.
      const normalized = Type.fromBuffer(value.toBuffer())
      return { fixtureType, value: normalized.toString() }
    }
  if (Array.isArray(value)) return value.map(encodeCardRecoveryFixture)
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, encodeCardRecoveryFixture(item)]),
    )
  return value
}

/** The contract callback supplies its exact accepted profile, artifact snapshots and live RPC endpoints. */
export async function openCardRecoveryCallback({
  nodeUrl,
  l1Url,
  descriptor,
  profile,
  finality,
  artifacts,
  fundedAccount,
  signer,
  tokenImmutables,
  gatewayUrl,
}) {
  const browser = await openCardRecoveryBrowser({ nodeUrl, l1Url, gatewayUrl })
  let bridge
  try {
    if (signer) bridge = await installCardRecoverySigner(browser.page, signer)
    const configuration = encodeCardRecoveryFixture({
      descriptor,
      profile,
      finality: {
        l1ChainId: finality.l1ChainId,
        rollupAddress: finality.rollupAddress,
        protocolVersion: finality.protocolVersion,
        domain: finality.domain,
      },
      artifacts: [...new Set(artifacts)].map(contractArtifactToBuffer),
      fundedAccount,
      signer: bridge?.metadata,
      tokenImmutables,
    })
    await browser.configure(configuration)
    return {
      ...browser,
      get page() {
        return browser.page
      },
      async restart() {
        bridge?.close()
        await browser.restartBrowser()
        if (signer) bridge = await installCardRecoverySigner(browser.page, signer)
        await browser.configure(configuration)
      },
      async close() {
        return withCardRecoveryCleanup(() => bridge?.close(), [() => browser.close()])
      },
    }
  } catch (error) {
    return withCardRecoveryCleanup(() => {
      throw error
    }, [() => bridge?.close(), () => browser.close()])
  }
}

let observedRevert = false
let observedDelivery = false
let externalW
let externalRevert

async function openEventBrowser(event, gatewayUrl) {
  const ctx = event.context
  const deployment = ctx.fixtureDeployment
  assert.equal(deployment.nodeInfo.realProofs, true)
  assert(deployment.nodeRpcUrl && deployment.l1RpcUrls[0], "Live fixture RPC inputs are required")
  const w = decodeCardFastWithdrawal(event.withdrawal.canonicalBytes)
  const descriptor = {
    address: ctx.instance.address,
    classId: ctx.p.vault_class,
    programConfigHash: ctx.programConfigHash,
    secret: ctx.secret,
    config: {
      program: ctx.p,
      buffer: ctx.bufferInstance.address,
      initial_cardholder: ctx.alice,
    },
  }
  const funded = ctx.rollup.fundedAccount(ctx.alice)
  const browser = await openCardRecoveryCallback({
    gatewayUrl,
    nodeUrl: deployment.nodeRpcUrl,
    l1Url: deployment.l1RpcUrls[0],
    descriptor,
    profile: {
      programConfigHash: ctx.programConfigHash,
      protocolVersion: ctx.p.protocol_version,
      registry: { address: ctx.p.cosigner_registry, classId: ctx.p.cosigner_registry_class },
      domain: w.domain,
    },
    finality: {
      l1ChainId: deployment.l1ChainId,
      rollupAddress: deployment.rollupAddress.toString(),
      protocolVersion: ctx.p.protocol_version,
      domain: w.domain,
    },
    artifacts: Object.values(ctx.artifactCatalog),
    signer: ctx.portal.signer,
    tokenImmutables: await readOxideTokenImmutables(ctx.portal.portal),
    fundedAccount: {
      secret: funded.secret,
      salt: funded.salt,
      address: funded.address,
      classId: funded.instance.originalContractClassId,
      passkeySet: funded.passkeySet,
      instancePreimage: new SerializableContractInstancePreimage(funded.instance).toBuffer(),
    },
  })
  return { ctx, w, funded, browser }
}

async function gatewayFor(event) {
  const file = process.env.CARD_RECOVERY_GATEWAY_MODULE
  assert(file, "A genuine service gateway bootstrap module is required")
  const factory = await import(pathToFileURL(resolve(file)).href)
  assert.equal(typeof factory.openCardRecoveryGateway, "function")
  return factory.openCardRecoveryGateway(event)
}

/** The initial revert is external. Only key_active can create the genuine service command. */
export async function onRecoveryPhase(event) {
  assert.equal(event.version, 1)
  if (event.phase === "key_active") {
    assert(observedRevert, "The browser must verify the external reverted attempt first")
    assert(
      Buffer.from(event.withdrawal.canonicalBytes).equals(externalW),
      "The exact W must remain unchanged",
    )
    assert.equal(event.withdrawal.finalizedRevert.txHash.toString(), externalRevert.txHash)
    assert.equal(event.withdrawal.finalizedRevert.blockNumber.toString(), externalRevert.height)
  }
  let gateway
  let browser
  return withCardRecoveryCleanup(async () => {
    const live = await openEventBrowser(event)
    browser = live.browser
    if (event.phase === "key_active") {
      // Build and adopt the account before the bounded gateway session starts.
      await browser.adoptFundedAccount()
      gateway = await gatewayFor(event)
      const packet = gateway.packet
      assert(packet, "Key activation requires an actual admitted service command")
      assert(packet.sessionExpiresAt > Date.now(), "The recovery session must still be current")
      browser.setGatewayUrl(packet.gatewayUrl)
      const recovered = {
        packet,
        expectedW: event.withdrawal.canonicalBytes,
        externalAttempt: {
          txHash: event.withdrawal.finalizedRevert.txHash.toString(),
          expiresAtMs: Number(live.w.expiresAt) * 1000,
        },
      }
      await browser.openCommand(encodeCardRecoveryFixture(recovered))
      const reconciled = await browser.checkCommand()
      const first = reconciled.records.find((record) => record.id === packet.command.id)
      assert.equal(first.withdrawal.attempts[0].txHash, recovered.externalAttempt.txHash)
      assert.equal(first.withdrawal.attempts[0].outcome, "reverted")
      assert.equal(first.withdrawal.stage, "waitingApproval")
      // Restart the actual browser process on the same origin and profile. Authentication stays in host memory.
      await browser.restart()
      await browser.adoptFundedAccount()
      const resumed = await browser.openCommand(
        encodeCardRecoveryFixture({ packet, expectedW: recovered.expectedW }),
      )
      const saved = resumed.records.find((record) => record.id === packet.command.id)
      assert.deepEqual(saved, first)
      assert.equal(saved.operation, packet.command.operation)
      assert.deepEqual(saved.intent, packet.command.intent)
      const ready = await browser.checkCommand()
      assert.equal(ready.state.phase, "ready", ready.state.failure?.message)
      const sent = await browser.executeCommand()
      assert(sent.state.txHash, "The browser must retain the exact prepared transaction hash")
      assert.notEqual(sent.state.txHash, recovered.externalAttempt.txHash)
      const receipt = await waitForTx(
        live.ctx.rollup.context.aztecNode,
        TxHash.fromString(sent.state.txHash),
        { timeout: 600 },
      )
      await live.ctx.rollup.waitForReceiptProven(receipt)
      const delivered = await browser.checkCommand()
      assert.equal(delivered.state.phase, "delivered", delivered.state.failure?.message)
      assert.equal(delivered.state.txHash, sent.state.txHash)
      const final = delivered.records.find((record) => record.id === packet.command.id)
      assert.equal(final.withdrawal.attempts.length, 2)
      assert.equal(final.withdrawal.txHash, sent.state.txHash)
      assert.equal(final.withdrawal.attempts[0].txHash, recovered.externalAttempt.txHash)
      assert.equal(final.withdrawal.attempts.at(-1).outcome, "delivered")
      assert.equal(final.withdrawal.attempts.at(-1).txHash, sent.state.txHash)
      assert.deepEqual(final.intent, packet.command.intent)
      assert.equal(final.operation, packet.command.operation)
      observedDelivery = true
      console.log(
        "PASS browser exact service command restart, fresh approval, proof/send and finalized delivery (local trust limits)",
      )
      return { retryOwner: "browser", txHash: sent.state.txHash }
    }
    assert.equal(event.phase, "finalized_revert")
    gateway = await gatewayFor(event)
    assert.equal(gateway.packet, undefined, "An inactive key must not produce an admitted command")
    const { ctx, w, funded } = live
    const reverted = await browser.verifyAttempt(event.withdrawal.finalizedRevert.txHash.toString())
    assert.equal(reverted?.execution, "reverted")
    assert.equal(reverted?.mode, "finalized_l1_rpc")
    await browser.startRead()
    const read = await browser.finishRead()
    assert.equal(read.ok, true, read.error)
    assert(read.value, "A finalized Control read is required")
    const original = event.withdrawal.originalControl
    assert.equal(read.value.control.cardholder, original.cardholder.toString())
    assert.equal(read.value.control.epoch, original.epoch.toString())
    assert.equal(read.value.control.nonce, original.nonce.toString())
    assert(BigInt(read.value.height) >= BigInt(event.withdrawal.finalizedRevert.blockNumber))
    assert(BigInt(read.value.blockTime) < w.expiresAt)
    const adopted = await browser.adoptFundedAccount()
    assert.equal(adopted.address, funded.address.toString())
    assert.equal(adopted.classId, funded.instance.originalContractClassId.toString())
    assert.equal(adopted.authVerified, true)
    assert.equal(
      await browser.page.evaluate(() => globalThis.__cardRecoveryFixture.checkSigner()),
      ctx.portal.signer.teeRegistry.toString(),
    )
    externalW = Buffer.from(event.withdrawal.canonicalBytes)
    externalRevert = {
      txHash: event.withdrawal.finalizedRevert.txHash.toString(),
      height: event.withdrawal.finalizedRevert.blockNumber.toString(),
    }
    observedRevert = true
    console.log(
      "PASS browser external reverted effect and cold finalized unchanged Control (local trust limits)",
    )
  }, [() => browser?.close(), () => gateway?.close()])
}

/** The contract fixture separately verifies the browser-owned hash, exact W marker, nonce and balance deltas. */
export async function run() {
  assert(observedRevert && observedDelivery, "Both actual browser recovery phases are required")
  console.log(
    "Browser reverted-attempt recovery completed with explicit local signer and L1 trust limits",
  )
}
