import { beforeAll, it, describe, expect } from "vitest"
import { DeployOptions } from "@aztec/aztec.js/contracts"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  ObsidionAccount,
  ObsidionAuthenticatorInterface,
  ObsidionWalletTest,
} from "../../src/obsidion"
import {
  createEcdsaK256AuthenticatorService,
  type EcdsaK256AuthenticatorService,
} from "../../src/services/modules/EcdsaK256AuthenticatorService.js"
import { EcdsaK256ModuleContract, TokenContract } from "../../src/artifacts/index.js"
import { TIMEOUT } from "../../test/utils/index.js"
import { AUTH_TYPE } from "../../src/utils/types.js"
import { Fr } from "@aztec/aztec.js/fields"
import { createAuthenticator, deployEcdsaAuthenticatorContract } from "../account/utils"
import { setupTest } from "../utils/helper.js"
import { ContractInstanceRegistryArtifact } from "@aztec/protocol-contracts/instance-registry"

// pnpm test test/account/account.test.ts

let feePaymentMethod: SponsoredFeePaymentMethod
let deployOption: DeployOptions
let deployer: BaseAccount
let tokenContract: TokenContract

// Single ECDSA K256 Service
let ecdsaK256Service: EcdsaK256AuthenticatorService
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface

let obsidionWallet: ObsidionWalletTest
let obsidionAccount: ObsidionAccount

let secretKey: Fr

// let event = ContractInstanceUpdated {
//   CONTRACT_INSTANCE_UPDATED_MAGIC_VALUE,
//   address,
//   prev_contract_class_id,
//   new_contract_class_id,
//   timestamp_of_change,
// };

beforeAll(async () => {
  const {
    node: _node,
    pxe: _pxe,
    wallet,
    accounts: _accounts,
    contractService: _contractService,
    feePaymentMethod: _feePaymentMethod,
    deployOptions: _deployOptions,
  } = await setupTest(false)

  obsidionWallet = wallet
  deployer = _accounts[0]
  feePaymentMethod = _feePaymentMethod
  deployOption = _deployOptions

  ecdsaK256Service = createEcdsaK256AuthenticatorService(obsidionWallet, deployer)
  obsidionWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

  console.log("deploying ecdsa authenticator contract via service...")
  ecdsaAuthenticatorContract = await deployEcdsaAuthenticatorContract(
    ecdsaK256Service,
    deployOption,
  )

  console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())

  // Create authenticator via service
  ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)

  // Create a new secret key
  secretKey = Fr.random()
  console.log("secretKey: ", secretKey.toString())

  // Create obsidion account - should have pubkey index 0 (setup mode)
  obsidionAccount = await obsidionWallet.createObsidionAccount(secretKey, ecdsaAuthWitnessProvider)
}, TIMEOUT)

describe("Account setup flow (nuke-lazy)", () => {
  it(
    "should create account (not yet initialized) and fund account",
    async () => {
      // Verify pubkey index is 0 (setup mode installs at index 0)
      expect(ecdsaAuthWitnessProvider.getPubkeyIndex()).toBe(0n)
    },
    TIMEOUT,
  )
})
