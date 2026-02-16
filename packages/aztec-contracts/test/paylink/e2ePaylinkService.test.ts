import { beforeAll, it, describe, expect, afterAll } from "vitest"
import {
  AttestationFile,
  ParsedHashingData,
  parseHashingData,
} from "../../src/twitter/att_verifier_parsing/src"
import { setupAdditionalPXE, setupTest } from "../utils"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import {
  bytesToFields,
  ContractName,
  ContractService,
  DEFAULT_CONTRACTS,
  ObsidionWalletTest,
  ProvenTx,
  stringToFixedByteArray,
  TokenService,
  Visibility,
} from "../../src"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  Contract,
  ContractBase,
  ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec/aztec.js/contracts"
import { TwitterTLSContract } from "../../src/artifacts/TwitterTLS"
import { attestation2, attestation3 } from "./twitterTLSFixture"
import { ConstructorParams } from "../../src/services/PTENoDeploy"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { PaylinkInitParams, PaylinkService } from "../../src/services/PaylinkService"
import { Asset } from "./ZKPEscrow.test"
import { MessageContext } from "@aztec/stdlib/logs"
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
import { deriveKeys } from "@aztec/stdlib/keys"
import { GasSettings } from "@aztec/stdlib/gas"
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec/constants"
import { TxHash } from "@aztec/stdlib/tx"
import { keccak_256 } from "@noble/hashes/sha3"
import { sha256 } from "@noble/hashes/sha2"
import { Field } from "../../../mobile/aztec/simulator/dest/public/avm/avm_memory_types"
import { poseidon2 } from "@zkpassport/utils"
import { AztecNode } from "@aztec/aztec.js/node"

import { deriveMasterNullifierSecretKey, computeAppNullifierSecretKey } from "@aztec/stdlib/keys"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { GeneratorIndex } from "@aztec/constants"
import { siloNullifier } from "@aztec/stdlib/hash"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { computePartialAddress } from "@aztec/stdlib/contract"

const MAX_RESPONSE_NUM = 1
const ALLOWED_URL = ["https://api.x.com"]
const GRUMPKIN_BATCH_SIZE = 253
const MAX_URL_LEN = 1024

const DEFAULT_ACCOUNT_INDEX = 0
const SENDER_ACCOUNT_INDEX = 1
const RECEIVER_ACCOUNT_INDEX = 2

const tokenType = "USDC"
const asset: Asset = {
  name: "USDC",
  symbol: "USDC",
  address: "",
  decimals: 9,
  tokenType: tokenType,
}

describe("Twitter ZK TLS", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: AccountWithSecretKey
  let senderAccount: AccountWithSecretKey
  let recipientAccount: AccountWithSecretKey
  let contractService: ContractService
  let paymentMethod: SponsoredFeePaymentMethod
  let twitterTLSContract: ContractBase
  let attestationData: ParsedHashingData
  let instance: ContractInstanceWithAddress
  let secret: Fr
  let token: AztecAddress
  let tokenService: TokenService
  let mint_amount: number
  let classID: Fr
  let initHash: Fr
  let ciphertext: FieldLike[]
  let messageContext: MessageContext
  let twitterZKTLS: ContractInstanceWithAddress
  let twitterZKTLSAddress: AztecAddress
  let twitterZKTLSContract: TwitterTLSContract
  let artifact: ContractArtifact
  let txHash: TxHash
  let userHash: Fr
  let node: AztecNode
  let receiverWallet: ObsidionWalletTest
  let receiverAccount: AccountWithSecretKey
  let receiverTokenService: TokenService
  let attestationData2: ParsedHashingData
  let potentialNoteHashes: Fr[]
  let claimTxHash: TxHash

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _paymentMethod,
    } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[0]
    senderAccount = _accounts[1]
    recipientAccount = _accounts[2]
    contractService = _contractService
    paymentMethod = _paymentMethod
    node = _wallet.node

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
  })

  it("deal with the input param", () => {
    // TODO: depending on the paylink type, we will need to deal with
    // the input param differently for the paylink type
  })
})
