// ok im gonna have to make a helper to extract the name from the
// good ole circuit inputs first, ill add it to the ZKPassport helper.


//similar to the happypath test but using the paytoEmailService

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { ContractName, ContractProofData, ContractService, DEFAULT_CONTRACTS, EmailRegistryContract, MethodOptions, OuterCircuitInputsHelper, OuterCircuitInputs, sendEmptyTxs, SubCircuitProof, TokenService, Visibility, ZKPassportHelper } from "../../src"
import {
  setupTest,
  restoreFetch,
  generateJwt,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  createJwtPayload,
  createSecondJwtPayload,
  setupJwtMocking,
  shouldProfile,
} from "../utils"
import { prepareJwtFromGoogle, PublicKeyRegistry } from "../../src/email"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { PayToEmailService } from "../../src/services/PayToEmailService"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { bundleNameProofFromFixture } from "../fixtures/zkPassport/zkPassportFixtures"
import { getDiscloseParameterCommitment } from '@zkpassport/utils'
import { ConstructorParams } from "../../src/services/PTENoDeploy"
import { FieldLike } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/aztec.js/fields"
import { computePartialAddress, getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import { deriveKeys } from "@aztec/stdlib/keys"
import { ZKPEscrowContract } from "../../src/artifacts/ZKPEscrow"

const profile = shouldProfile()

export type Asset = {
  name: string
  symbol: string
  address: string
  decimals: number
  tokenType: string
  balance?: number
  publicBalance?: number
  privateBalance?: number
  price?: number
  change?: number
  changeAmount?: number
  logo?: string
}

describe("Pay to Email", () => {
  let wallet: ObsidionWalletTest
  let emailRegistryContract: EmailRegistryContract
  let jwt: string
  let jwt2: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt1: any
  let processedJwt2: any
  let preEmailHash1: bigint
  let subHash1: bigint
  let token: AztecAddress
  let mint_amount: number
  let recipientAccount: AccountWithSecretKey
  let tokenService: TokenService
  let senderAccount: AccountWithSecretKey
  let deployerAccount: AccountWithSecretKey
  let paytoEmailService: PayToEmailService
  let payToEmailSecret: string
  let payToEmailPartialAddress: string
  let payToEmailSender: string
  let payToEmailToken: string
  let payToEmailSecret2: string
  let payToEmailPartialAddress2: string
  let networkID: bigint
  let paramCommitmentString: string
  let paramCommitment: bigint
  let contractService: ContractService
  let formattedProof: OuterCircuitInputs
  let ptZKP: ZKPEscrowContract

  // The token has 9 decimals, so we need a small human-readable amount
  const sendAmount = "10" // Will be converted to full units by the service based on 9 decimals

  const tokenType = "USDC"

  type EscrowConstructorParams = {
    amount: bigint
    name_hash: FieldLike
    token: AztecAddress
    registry_address: AztecAddress
    from_claimable: bigint
    until_claimable: bigint
  }

  let asset: Asset = {
    name: "USDC",
    symbol: "USDC",
    address: "",
    decimals: 9,
    tokenType: tokenType,
  }

  beforeAll(async () => {
    // Setup JWT mocking
    // const jwtPayload = createJwtPayload()
    // const jwtPayload2 = createSecondJwtPayload(jwtPayload)
    // const { jwt: generatedJwt, keyPairs } = setupJwtMocking(jwtPayload)
    // jwt = generatedJwt
    // // Generate second JWT with different email for wrong-person test
    // jwt2 = generateJwt(jwtPayload2, keyPairs[0])

    const { wallet: _wallet, accounts: _accounts, contractService: _contractService } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[0]
    senderAccount = _accounts[1]
    recipientAccount = _accounts[2]
    contractService = _contractService

    tokenService = await TokenService.create(wallet, senderAccount)

    const tokenContract = await tokenService.deployToken("USDC", "USDC", 9, {
      minter: senderAccount.getAddress(),
      deployerAccount: senderAccount,
    })
    token = tokenContract.address

    console.log("token deployed paytoemail", token.toString())

    asset.address = token.toString()

    // Mint enough tokens for the test
    // We're using raw amount directly with useRawAmount=true
    mint_amount = Number(1000000000000000000)

    const mint = await tokenService.mintToken(
      tokenContract.address,
      senderAccount.getAddress(),
      mint_amount.toString(),
      Visibility.PRIVATE,
      { userAccount: senderAccount, useRawAmount: true },
    )

    await mint.txPromise

    // networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])

    // // Initialize EmailRegistryService for contract deployment and Google key management
    // emailRegistryService = new EmailRegistryService(
    //   wallet,
    //   deployerAccount,
    //   BACKEND_URL,
    //   GOOGLE_CLIENT_ID,
    //   networkID.toString(),
    // )

    // emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    // emailRegistryAddress = emailRegistryContract.address
    // // Update Google public keys using the service
    // await emailRegistryService.addAudToContract()

    // // Setup for JWT processing
    // publicKeyRegistry = new PublicKeyRegistry()
    // const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    // processedJwt1 = processedJwt.input
    // preEmailHash1 = processedJwt.emailHash
    // subHash1 = processedJwt.subHash

    // // Process second JWT for wrong-person test
    // const processedJwtWrong = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
    // processedJwt2 = processedJwtWrong.input

    // const block1 = await wallet.node.getBlockNumber()
    // console.log("block1", block1)

    // Explicitly register JWT ID with contract to ensure it's available
    // await sendEmptyTxs(wallet, deployerAccount, 2)
  })

  afterAll(() => {
    restoreFetch()
  })

  it("processes the name proof for the contract", async() => {
    const { proof } = await bundleNameProofFromFixture()
    console.log("proof: ", proof)
    expect(proof).toBeDefined()
    // Format proofs for contract
    const proofsArray = [proof.proof_a, proof.proof_b, proof.proof_c, proof.proof_d]
    const baseSubproofs = [proof.proof_a, proof.proof_b, proof.proof_c]
    const disclosureProof = proof.proof_d
    formattedProof = await OuterCircuitInputsHelper.prepareOuterCircuitInputs(
      baseSubproofs,
      disclosureProof,
    )

    expect(formattedProof).toBeDefined()

  })

  it("formats the name for the contract", async () => {
    const discloseMask = [
        0, 0, 0, 0, 0,
        1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0
      ]
      const disclosedBytes = [
        0, 0, 0, 0, 0,
        83, 77, 73, 84, 72, 60, 60, 74, 79, 72, 78,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0
      ]
    const firstName = "John"
    const lastName = "Smith"
    const name = ZKPassportHelper.formatName(firstName, lastName)

    expect(name.formattedName).toBe("SMITH<<JOHN")
    expect(name.discloseMask).toEqual(discloseMask)
    expect(name.disclosedBytes).toEqual(disclosedBytes)

    // calculate the param commitment, this is the namehash for the contract
    paramCommitment = await getDiscloseParameterCommitment(name.discloseMask, name.disclosedBytes)
    console.log("paramCommitment: ", paramCommitment)
    expect(paramCommitment).toBeDefined()

    // have the param commiment as a 0x string
    paramCommitmentString = "0x" + paramCommitment.toString(16)
    console.log("paramCommitmentString: ", paramCommitmentString)
    expect(paramCommitmentString).toBeDefined()
  })



  // '0x2b9e38cbd87fa998f8b9a178d02deb8d55844f2939a730cedb889874403c1669',
  //     '0x000000000000000000000000000000000000000000000000000000006985ecb7',
  //     '0x0048a1e4503fa64613d6a6b8aefa0c0ef41ad88fb48bf8e7d94938cd7c089f24',
  //     '0x0050d858e0985ecc7f60418aaf0cc5ab587f42c2570a884095a9e8ccacd0f654',
  //     '0x2aea4ec39f33855ac29cfd577921ca59a58fda1e3cec708e8a2e12ce934ab5a3',
  //     '0x0000000000000000000000000000000000000000000000000000000000000002',
  //     '0x0acc978b390e636ce8a1adb4ce4e8c1be8417fc42a6c5d5b67bdc705b6bca9cd'

  it("it creates an escrow commiting to the name", async () => {

    const sendAmount = 1000n
    const registry_address = await AztecAddress.random()

    const from_claimable = Math.floor(Date.now() / 1000)
    const until_claimable = Math.floor(Date.now() / 1000) + 90 // 90 seconds

    const constructorParams: EscrowConstructorParams = {
      amount: sendAmount,
      name_hash: paramCommitment,
      registry_address: registry_address,
      token: token,
      from_claimable: BigInt(from_claimable),
      until_claimable: BigInt(until_claimable),
    }

    const artifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.zkpEscrow as ContractName,
    )
    const secret = Fr.random()
    const instance = await getContractInstanceFromInstantiationParams(
      artifact,
      {
        constructorArgs: [constructorParams.amount, constructorParams.name_hash, constructorParams.token, constructorParams.registry_address, constructorParams.from_claimable, constructorParams.until_claimable],
        salt: new Fr(0n),
        publicKeys: (await deriveKeys(secret)).publicKeys,
      }
    )

    const ZKPContract = await wallet.registerContract(instance, artifact, secret)
    const ZKPAddress = ZKPContract.address
    const ZKPPartialAddress = await computePartialAddress(instance)

    const tokenArtifact = await contractService.getArtifactForContract(
      asset.symbol as ContractName,
    )
    const tokenInstance = await contractService.getContractWithArtifactAndAddress(
      AztecAddress.fromString(asset.address),
      wallet,
      tokenArtifact,
    )

    const tokenTransferCall = tokenInstance.methods.transfer_private_to_private(
      senderAccount.getAddress(),
      ZKPAddress,
      sendAmount,
      0,
    )

    const authwit = await wallet.createAuthWit(senderAccount.getAddress(), { caller: ZKPAddress, call: await tokenTransferCall.getFunctionCall() });

    ptZKP = ZKPEscrowContract.at(ZKPAddress, artifact, wallet)

    const constructorCall = ptZKP.methods.constructor(constructorParams.amount, constructorParams.name_hash, constructorParams.token, constructorParams.registry_address, constructorParams.from_claimable, constructorParams.until_claimable)

    const sim = await constructorCall.simulate({ from: senderAccount.getAddress(), authWitnesses: [authwit] })

    const tx = await constructorCall.send({ from: senderAccount.getAddress(), authWitnesses: [authwit] }).wait()

    const balanceAfter = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
    console.log("balanceAfter: ", balanceAfter)
    expect(balanceAfter).toBeLessThan(mint_amount)

    expect(tx).toBeDefined()
  })

  it("mr recipient can claim the escrow", async () => {
    // const { committed_inputs, ...inputs } = formattedProof
    // formattedProof = {
    //   ...formattedProof,
    //   certificate_registry_root: Fr.fromString(formattedProof.certificate_registry_root),
    //   circuit_registry_root: paramCommitment,
    //   current_date: Math.floor(Date.now() / 1000),
    //   param_commitments: [paramCommitment],
    //   service_scope: paramCommitment,
    //   service_subscope: paramCommitment,
    //   nullifier_type: paramCommitment,
    //   scoped_nullifier: paramCommitment,
    // }

    const claimCall = ptZKP.methods.claim(formattedProof)

    const profileResult = await claimCall.profile({
      from: recipientAccount.getAddress(),
      profileMode: "gates",
      skipProofGeneration: true,
    })

    const executionNames = (await claimCall.request()).calls.map((call) => call.name)
    console.log("Profile results:", profileResult.executionSteps, executionNames)


    const sim = await claimCall.simulate({ from: recipientAccount.getAddress() })

    const tx = await claimCall.send({ from: recipientAccount.getAddress() }).wait()

    console.log("tx: ", tx)
    expect(tx).toBeDefined()

    const balanceAfter = await tokenService.getPrivateBalance(token, recipientAccount.getAddress())
    console.log("balanceAfter: ", balanceAfter)
    expect(balanceAfter).toBeGreaterThan(0)
  })

})
