import { beforeAll, describe, expect, it } from "vitest"
import { setupTest } from "../utils"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { Token, TokenContract, TokenService, Visibility } from "../../src"
import { BaseAccount } from "@aztec/aztec.js/account"
import { DripperContract } from "../../src/artifacts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { shouldProfile } from "../utils/testFlags.js"

const profile = shouldProfile()

describe("Dripper", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let tokenContract: TokenContract
  let options: SendInteractionOptions
  let tokenService: TokenService
  let token: Token
  let dripperContract: DripperContract
  let dripperAddress: AztecAddress

  const amount = 100n

  beforeAll(async () => {
    const {
      node: _node,
      pxe: _pxe,
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod,
    } = await setupTest()

    tokenService = await TokenService.create(_wallet, _accounts[0])

    deployerAccount = _accounts[0]
    recipientAccount = _accounts[1]
    options = {
      from: deployerAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    }

    token = {
      address: "",
      name: "DAI",
      symbol: "DAI",
      decimals: 9,
    }
  })

  it("should deploy dripper", async () => {
    dripperContract = await tokenService.deployDripper({
      deployerAccount,
      sendOptions: options,
    })
    dripperAddress = dripperContract.address
    console.log("dripperAddress: ", dripperAddress.toString())
    expect(dripperAddress).toBeDefined()
  })

  it("should deploy a token", async () => {
    tokenContract = await tokenService.deployToken(token.name, token.symbol, token.decimals, {
      minter: dripperAddress,
      deployerAccount,
      sendOptions: options,
    })
    console.log("tokenAddress: ", tokenContract.address)
    expect(tokenContract.address).toBeDefined()
    token.address = tokenContract.address.toString()
  })

  it("should drip to public", async () => {
    options.from = recipientAccount.getAddress()

    const tokenAddress = AztecAddress.fromString(token.address)

    const balanceBefore = await tokenService.getPublicBalance(
      tokenAddress,
      recipientAccount.getAddress(),
    )
    console.log("balanceBefore: ", balanceBefore)

    const dripTx = await tokenService.dripToken(
      tokenAddress,
      amount.toString(),
      Visibility.PUBLIC,
      {
        userAccount: recipientAccount,
        sendOptions: options,
        profile,
      },
    )

    await dripTx.txPromise

    const balanceAfter = await tokenService.getPublicBalance(
      AztecAddress.fromString(token.address),
      recipientAccount.getAddress(),
    )
    console.log("balanceAfter: ", balanceAfter)
    expect(balanceAfter - balanceBefore).toBe(
      await tokenService.parseAmount(
        amount.toString(),
        AztecAddress.fromString(token.address),
        token.decimals,
      ),
    )
  })

  it("should drip to private", async () => {
    options.from = recipientAccount.getAddress()

    const tokenAddress = AztecAddress.fromString(token.address)

    const balanceBefore = await tokenService.getPrivateBalance(
      tokenAddress,
      recipientAccount.getAddress(),
    )
    console.log("balanceBefore: ", balanceBefore)

    const dripTx = await tokenService.dripToken(
      tokenAddress,
      amount.toString(),
      Visibility.PRIVATE,
      {
        userAccount: recipientAccount,
        sendOptions: options,
        profile,
      },
    )
    await dripTx.txPromise

    // need to be explicit about the account we are getting the balance from,
    // having this.account as the simulator will not work
    const balanceAfter = await tokenService.getPrivateBalance(
      AztecAddress.fromString(token.address),
      recipientAccount.getAddress(),
      recipientAccount,
    )
    console.log("balanceAfter: ", balanceAfter)
    expect(balanceAfter - balanceBefore).toBe(
      await tokenService.parseAmount(
        amount.toString(),
        AztecAddress.fromString(token.address),
        token.decimals,
      ),
    )
  })
})
