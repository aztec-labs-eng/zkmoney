/**
 * The wallet-side approval gate against a real fleet shape: one enclave approved on the token, one
 * registered on the L1 portal only. Needs `aztec start --local-network` with anvil, like the token
 * suite.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../../src/oxide/index.js"
import { TeeSignerNotApprovedError, type TokenService } from "../../src/index.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { registerUnapprovedTeeSigner, setupOxideTokenSandbox } from "../utils/oxideTokenSandbox.js"

describe("TEE signer approval gate (sandbox)", () => {
  let wallet: ObsidionWalletTest
  let tokenService: TokenService
  let approvedSigner: LocalTeeSigner
  let unapprovedSigner: LocalTeeSigner
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver
  let sender: BaseAccount
  let recipient: BaseAccount
  /** `aztecNode.sendTx` as the wallet sees it; the RPC client is a Proxy, so it is wrapped, not spied. */
  let sendTx: ReturnType<typeof vi.fn>

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({ initialFundHuman: "100" })
    ;({ wallet, tokenService, resolveSpendMetadata, resolveDepositSpendMetadata } = sandbox)
    approvedSigner = sandbox.teeSigner
    sender = sandbox.accounts[0]!
    recipient = sandbox.accounts[1]!
    unapprovedSigner = await registerUnapprovedTeeSigner(sandbox)

    const walletInternals = wallet as unknown as { aztecNode: AztecNode }
    const node = walletInternals.aztecNode
    sendTx = vi.fn((...args: unknown[]) => (node.sendTx as (...a: unknown[]) => unknown)(...args))
    walletInternals.aztecNode = new Proxy(node, {
      get: (target, prop, receiver) =>
        prop === "sendTx" ? sendTx : Reflect.get(target, prop, receiver),
    })
  })

  afterAll(() => {
    tokenService?.setTeeSigner(approvedSigner)
  })

  const send = (amount: string) =>
    tokenService.sendToken(recipient.getAddress(), amount, {
      userAccount: sender,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
    })

  it("refuses to sign with an enclave the portal registered but the token never approved", async () => {
    tokenService.setTeeSigner(unapprovedSigner)
    const senderBefore = await tokenService.getBalance(sender)
    const recipientBefore = await tokenService.getBalance(recipient)

    const result = await send("5")
    const err = await result.txPromise.then(
      () => undefined,
      (e) => e,
    )

    expect(err).toBeInstanceOf(TeeSignerNotApprovedError)
    expect(
      (err as TeeSignerNotApprovedError).enclaveAddress.equals(unapprovedSigner.ethAddress),
    ).toBe(true)
    await expect(result.txHash).rejects.toBeInstanceOf(TeeSignerNotApprovedError)
    expect(sendTx).not.toHaveBeenCalled()
    expect(await tokenService.getBalance(sender)).toBe(senderBefore)
    expect(await tokenService.getBalance(recipient)).toBe(recipientBefore)
  })

  it("still sends with the approved enclave", async () => {
    tokenService.setTeeSigner(approvedSigner)
    const recipientBefore = await tokenService.getBalance(recipient)
    const amount = await tokenService.parseAmount("5")

    const result = await send("5")
    const { txHash } = await result.txPromise

    expect(txHash).toBeTruthy()
    expect(sendTx).toHaveBeenCalledTimes(1)
    expect(await tokenService.getBalance(recipient)).toBe(recipientBefore + amount)
  })
})
