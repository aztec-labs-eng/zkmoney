import { beforeAll, it, describe, expect } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec-labs/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import {
  ContractService,
  NodeContractServiceStorage,
  Network,
  getSponsoredFPCInstance,
} from "../../src/index.js"

import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { type TestTokenContract, DepositContract } from "@obsidion/contracts"
import type { OxideTokenContract } from "../../src/index.js"
import { TIMEOUT, deployTestToken, shouldProfile } from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { SANDBOX_URL } from "../utils/constants.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { AccountFeePaymentMethodOptions } from "@aztec-labs/entrypoints/account"
import {
  createAlphaTeeHelpers,
  getSandboxGasSettings,
  proveAndSendTxRequest,
  teeContextFromSandbox,
} from "./helpers.js"
import { emptyTransferMeta } from "@obsidion/core/constants"

async function deployDepositContract(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
): Promise<DepositContract> {
  const pre_artifact = await import(
    "../../../contracts/src/artifacts/target/deposit/deposit_contract-Deposit.json"
  )
  const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)
  const result = await DepositContract.deploy(wallet, artifact).send({ from })
  return result.contract
}

let obsidionWallet: ObsidionWalletTest
let deployer: BaseAccount
let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
let oxideToken: OxideTokenContract
let fundPrivateBalance: Awaited<ReturnType<typeof setupOxideTokenSandbox>>["fundPrivateBalance"]
let tee: ReturnType<typeof createAlphaTeeHelpers>

beforeAll(async () => {
  const sandbox = await setupOxideTokenSandbox()

  obsidionWallet = sandbox.wallet
  deployer = sandbox.accounts[0]!
  sponsoredFeePaymentMethod = sandbox.sponsoredFeePaymentMethod
  oxideToken = sandbox.tokenContract
  fundPrivateBalance = sandbox.fundPrivateBalance

  tee = createAlphaTeeHelpers(teeContextFromSandbox(sandbox))
}, TIMEOUT)

function getTxStatus(result: { receipt?: { status?: string }; status?: string }) {
  return result?.receipt?.status ?? result?.status
}

async function createAlphaTestAccount(): Promise<{
  account: ObsidionAccount
  authProvider: EcdsaK256AlphaAuthProvider
  secretKey: Fr
}> {
  const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
  const secretKey = Fr.random()

  const account = await obsidionWallet.createObsidionAccount(secretKey, authProvider)

  return { account, authProvider, secretKey }
}

async function deployAndFundToken(
  targetAddress: AztecAddress,
  amount: bigint = BigInt(10e18),
): Promise<OxideTokenContract> {
  await fundPrivateBalance({ amount, recipient: targetAddress })
  return oxideToken
}

describe("Alpha Account: entrypoint", () => {
  let alphaAccount: ObsidionAccount

  it(
    "should create alpha account and fund it",
    async () => {
      const { account } = await createAlphaTestAccount()
      alphaAccount = account
      await deployAndFundToken(alphaAccount.getAddress())
    },
    TIMEOUT,
  )

  it(
    "should execute the account's first tx via entrypoint (profile)",
    async () => {
      const { batchCall, sendOptions } = await tee.buildTeeCall(alphaAccount, {
        kind: "transfer",
        from: alphaAccount.getAddress(),
        to: await AztecAddress.random(),
        amount: BigInt(1e18),
      })

      if (shouldProfile()) await tee.profileTeeBatch(batchCall, sendOptions.from, "entrypoint")

      const tx = await batchCall.send(sendOptions)
      expect([TxStatus.CHECKPOINTED, TxStatus.PROVEN]).toContain(getTxStatus(tx))
    },
    TIMEOUT,
  )
})

describe("Alpha Account: tx nonce replay", () => {
  it(
    "a signed app payload cannot execute twice",
    async () => {
      const { account } = await createAlphaTestAccount()

      const payload = await sponsoredFeePaymentMethod.getExecutionPayload()
      const options = {
        txNonce: Fr.random(),
        feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
      }
      const buildRequest = async () =>
        account.createTxExecutionRequest(
          payload,
          await getSandboxGasSettings(obsidionWallet.node),
          await obsidionWallet.getChainInfo(),
          options,
        )

      const first = await buildRequest()
      const receipt = await proveAndSendTxRequest(obsidionWallet.pxe, obsidionWallet.node, first)
      expect([TxStatus.CHECKPOINTED, TxStatus.PROVEN]).toContain(receipt.status)

      const replay = await buildRequest()
      expect(replay.salt.equals(first.salt)).toBe(false)
      await expect(
        proveAndSendTxRequest(obsidionWallet.pxe, obsidionWallet.node, replay),
      ).rejects.toThrow(/Existing nullifier/)
    },
    TIMEOUT * 2,
  )
})

describe("Alpha Account: entrypoint_with_intent", () => {
  let alphaAccount: ObsidionAccount
  let authProvider: EcdsaK256AlphaAuthProvider
  let tokenContract: OxideTokenContract
  let depositContract: DepositContract

  it(
    "should create alpha account and deploy contracts",
    async () => {
      const result = await createAlphaTestAccount()
      alphaAccount = result.account
      authProvider = result.authProvider

      tokenContract = await deployAndFundToken(alphaAccount.getAddress())

      depositContract = await deployDepositContract(obsidionWallet, deployer.getAddress())
    },
    TIMEOUT,
  )

  it(
    "should execute authwit tx via entrypoint_with_intent (profile)",
    async () => {
      const nonce = Fr.random()
      const depositCall = depositContract.methods.deposit_private(
        alphaAccount.getAddress(),
        BigInt(1e18),
        nonce,
        tokenContract.address,
      )

      const intentAction = {
        caller: depositContract.address,
        action: tokenContract.methods.transfer(
          alphaAccount.getAddress(),
          depositContract.address,
          BigInt(1e18),
          emptyTransferMeta(),
          nonce,
        ),
      }

      const requestHash = await computeAuthWitMessageHash(intentAction, {
        chainId: alphaAccount.getChainId(),
        version: alphaAccount.getVersion(),
      })

      const authWitness = await authProvider.createAuthWit(requestHash)
      const authWitnesses = [authWitness]

      const { batchCall, sendOptions } = await tee.buildTeeCall(alphaAccount, {
        kind: "outerCall",
        interaction: depositCall,
        authwits: authWitnesses,
      })

      if (shouldProfile())
        await tee.profileTeeBatch(batchCall, sendOptions.from, "entrypoint_with_intent")

      const tx = await batchCall.send(sendOptions)
      expect([TxStatus.CHECKPOINTED, TxStatus.PROVEN]).toContain(getTxStatus(tx))
    },
    TIMEOUT,
  )
})

describe.skip("Alpha Account: entrypoint_with_intent (auto-discover authwit, proving)", () => {
  const PROVING_TIMEOUT = TIMEOUT * 4

  let provingWallet: ObsidionWalletTest
  let provingDeployer: BaseAccount
  let alphaAccount: ObsidionAccount
  let authProvider: EcdsaK256AlphaAuthProvider
  let tokenContract: TestTokenContract
  let depositContract: DepositContract

  beforeAll(async () => {
    const node = createAztecNodeClient(SANDBOX_URL)
    const provingStorage = new NodeContractServiceStorage(Network.SANDBOX)
    provingWallet = await ObsidionWalletTest.create(
      node,
      { proverEnabled: true, dataDirectory: `pxe-proving-${Date.now()}` },
      undefined,
      {
        contractService: (node, pxe) =>
          new ContractService(provingStorage, node, pxe, Network.SANDBOX, {
            source: "local-ledger",
            oxideEnvProfile: null,
          }),
      },
    )

    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await provingWallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
    await provingWallet.pxe.registerContract(sponsoredFPCInstance)

    const accountsData = await getInitialTestAccountsData()
    const accounts = await Promise.all(
      accountsData.map(async (accountData) => {
        const manager = await provingWallet.createSchnorrAccount(
          accountData.secret,
          accountData.salt,
          accountData.signingKey,
          accountData.type,
        )
        const completeAddress = await manager.getCompleteAddress()
        return manager.getAccountContract().getAccount(completeAddress) as BaseAccount
      }),
    )
    await provingWallet.setAccounts(accounts)
    provingDeployer = accounts[0]!

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
    alphaAccount = await provingWallet.createObsidionAccount(Fr.random(), authProvider)

    const tokenResult = await deployTestToken(
      provingWallet,
      provingDeployer.getAddress(),
      provingDeployer.getAddress(),
      alphaAccount.getAddress(),
      BigInt(10e18),
    )
    tokenContract = tokenResult.contract as TestTokenContract

    await tokenContract.methods
      .transfer(
        alphaAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        emptyTransferMeta(),
        0,
      )
      .send({ from: alphaAccount.getAddress() })

    depositContract = await deployDepositContract(provingWallet, provingDeployer.getAddress())
  }, PROVING_TIMEOUT)

  it(
    "auto-discovers authwit via simulation and proves successfully (no .send authWitnesses)",
    async () => {
      const nonce = Fr.random()
      const depositCall = depositContract.methods.deposit_private(
        alphaAccount.getAddress(),
        BigInt(1e18),
        nonce,
        tokenContract.address,
      )

      const tx = await depositCall.send({ from: alphaAccount.getAddress() })
      expect([TxStatus.CHECKPOINTED, TxStatus.PROVEN]).toContain(getTxStatus(tx))
    },
    PROVING_TIMEOUT,
  )
})
