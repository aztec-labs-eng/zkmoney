import { beforeAll, describe, expect, it } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { parseUnits } from "viem"
import { EthAddress } from "@aztec/aztec.js/addresses"

import { TokenService } from "../../src/index.js"
import { TokenBridgeService } from "../../src/services/TokenBridgeService.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { setupTest } from "../utils"

describe("TokenBridgeService — exitToL1Private", () => {
  let wallet: ObsidionWalletTest
  let tokenService: TokenService
  let bridgeService: TokenBridgeService

  let deployerAccount: BaseAccount
  let userAccount: BaseAccount

  const tokenDecimals = 9
  const mintAmount = "500"

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
    } = await setupTest(false)

    wallet = _wallet
    deployerAccount = _accounts[0]
    userAccount = _accounts[1]

    tokenService = await TokenService.create(wallet, deployerAccount, "DAI")
    bridgeService = await TokenBridgeService.create(wallet, deployerAccount, tokenService)

    // Deploy bridge (it will be the minter)
    const bridge = await bridgeService.deployBridge(
      deployerAccount.getAddress(),
      EthAddress.ZERO,
      0n,
      { deployerAccount },
    )

    // Deploy token with bridge as minter
    await tokenService.deployToken("Dai Stablecoin", "DAI", tokenDecimals, {
      minter: bridge.address,
      deployerAccount,
    })

    // Set token on bridge
    await bridgeService.setToken(tokenService.tokenAddress, { userAccount: deployerAccount })

    // Drip tokens to deployer
    const dripTx = await bridgeService.dripToken(mintAmount, { userAccount: deployerAccount })
    await dripTx.txPromise
  })

  it("should exit tokens to L1 and reduce private balance", async () => {
    const exitRawAmount = 100_000_000n // 0.1 DAI in raw (9 decimals)

    const balanceBefore = await tokenService.getBalance(deployerAccount)
    expect(balanceBefore).toBeGreaterThanOrEqual(exitRawAmount)

    const result = await bridgeService.exitToL1Private(
      EthAddress.ZERO,
      exitRawAmount.toString(),
      { userAccount: deployerAccount, useRawAmount: true },
    )
    const settled = await result.txPromise

    expect(result.txHash).toBeDefined()
    // Unit 1: result must surface the L2 blockNumber so the mobile client can POST
    // it to the bridge-relayer's /withdraw endpoint.
    expect(typeof settled.blockNumber).toBe("number")
    expect(settled.blockNumber).toBeGreaterThan(0)

    // The mobile hook also depends on `amount` / `humanReadableAmount` /
    // `l1Recipient` on the settled result — a silent SDK regression that
    // dropped any of these would surface on-device as "upgrade the sdk
    // patch" runtime errors. Lock the full shape here.
    expect(typeof settled.amount).toBe("bigint")
    expect(settled.amount).toBe(exitRawAmount)
    expect(typeof settled.humanReadableAmount).toBe("string")
    expect(settled.humanReadableAmount.length).toBeGreaterThan(0)
    expect(typeof settled.l1Recipient).toBe("string")
    expect(settled.l1Recipient.toLowerCase()).toBe(EthAddress.ZERO.toString().toLowerCase())
    expect(typeof settled.txHash).toBe("string")
    expect(settled.txHash).toMatch(/^0x[0-9a-fA-F]+$/)

    const balanceAfter = await tokenService.getBalance(deployerAccount)
    expect(balanceBefore - balanceAfter).toBe(exitRawAmount)
  })

  it("should exit full balance to L1", async () => {
    const balanceBefore = await tokenService.getBalance(deployerAccount)
    expect(balanceBefore).toBeGreaterThan(0n)

    const result = await bridgeService.exitToL1Private(
      EthAddress.ZERO,
      balanceBefore.toString(),
      { userAccount: deployerAccount, useRawAmount: true },
    )
    await result.txPromise

    const balanceAfter = await tokenService.getBalance(deployerAccount)
    expect(balanceAfter).toBe(0n)
  })

  it("should fail when exiting more than available balance", async () => {
    // Balance is 0 after previous test — any amount should fail
    const result = await bridgeService.exitToL1Private(
      EthAddress.ZERO,
      "1",
      { userAccount: deployerAccount, useRawAmount: true },
    )
    await expect(result.txPromise).rejects.toThrow()
  })
})
