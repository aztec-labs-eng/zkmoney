/**
 * The wallet's card Vault path on a local network (ZKM-2669): the wallet's own CardVaultService deploys the Vault,
 * notes a card in it, funds it with one token transfer, sends a co-signed withdrawal through the TEE `outerCall`
 * flow, and records an independent exit request. The Card System's co-signature is made here with the same message
 * as the Card System's Account API (zkmoney-card `vault-client` `cosignMessage`).
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  cardKeyOf,
  cardRefOf,
  cardVaultKeysOf,
  exitIdOf,
} from "../../src/services/card/cardKeys.js"
import {
  type CardProgramConfig,
  CardVaultService,
  cardVaultOf,
} from "../../src/services/card/CardVaultService.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"

/** `COSIGN_MESSAGE_DOMAIN` of the CardVault contract: "cosign-msg" in ASCII. */
const COSIGN_MESSAGE_DOMAIN = new Fr(0x636f7369676e2d6d7367n)
const UNIT = 10n ** 18n

describe("card Vault through the wallet", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let service: CardVaultService
  let program: CardProgramConfig
  let cosignerKey: GrumpkinScalar
  const msk = Fr.random()

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: 0,
      holderAccountIndex: 0,
      initialFundHuman: "1000",
    })
    const owner = sandbox.accounts[0]!
    await sandbox.wallet.setAccounts([owner])
    cosignerKey = GrumpkinScalar.random()
    program = {
      cosigner: await new Schnorr().computePublicKey(cosignerKey),
      payer: sandbox.accounts[1]!.getAddress(),
      settlement: sandbox.accounts[1]!.getAddress(),
      token: sandbox.tokenContract.address,
      dailyPayCap: 10_000n * UNIT,
    }
    const cardKey = await cardKeyOf(msk)
    const vault = await cardVaultOf(await cardVaultKeysOf(msk, 0), cardKey.keyHash, program)
    service = new CardVaultService(
      sandbox.wallet,
      owner.getAddress(),
      vault,
      program,
      sandbox.teeSigner,
    )
  })

  afterAll(async () => {
    await sandbox?.wallet.stop?.()
  })

  const vaultBalance = async () => {
    const { result } = await sandbox.tokenContract.methods
      .balance_of(service.address)
      .simulate({ from: sandbox.accounts[0]!.getAddress(), additionalScopes: [service.address] })
    return BigInt(result as bigint)
  }

  it("deploys the Vault and notes a card", async () => {
    await service.register()
    expect(await service.isDeployed()).toBe(false)
    await service.deploy((await cardKeyOf(msk)).keyHash)
    expect(await service.isDeployed()).toBe(true)
    await service.registerCard(cardRefOf("card_wallet_1"))
  })

  it("funds the Vault in one token transfer", async () => {
    const sent: { txPromise?: Promise<unknown> } = await sandbox.tokenService.sendToken(
      service.address,
      "100",
      {
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await sent.txPromise
    expect(await vaultBalance()).toBe(100n * 10n ** BigInt(sandbox.tokenDecimals))
  })

  it("withdraws with a co-signature through the TEE flow", async () => {
    const owner = sandbox.accounts[0]!.getAddress()
    const amount = 10n * 10n ** BigInt(sandbox.tokenDecimals)
    const header = await sandbox.node.getBlockData("latest")
    const expiry = BigInt(header!.header.globalVariables.timestamp) + 3600n
    const nonce = Fr.random()
    const message = await poseidon2Hash([
      COSIGN_MESSAGE_DOMAIN,
      service.address.toField(),
      new Fr(amount),
      owner.toField(),
      nonce,
      new Fr(expiry),
    ])
    const signature = await new Schnorr().constructSignature(message, cosignerKey)
    const before = await vaultBalance()
    await service.withdrawCosigned(
      {
        amountUnits: amount.toString(),
        nonce: nonce.toString(),
        expiry: expiry.toString(),
        signature: signature.toLimbFields().map((limb) => limb.toString()),
      },
      owner,
      sandbox.tokenContract,
      sandbox.resolveSpendMetadata,
    )
    expect(before - (await vaultBalance())).toBe(amount)
  })

  it("records an independent exit request with no Labs service", async () => {
    await service.requestExit(
      5n * 10n ** BigInt(sandbox.tokenDecimals),
      sandbox.accounts[0]!.getAddress(),
      await exitIdOf(msk, 0),
    )
  })
})
