import { it } from "vitest"
import {
  AccountManager,
  AuthWitness,
  AuthWitnessProvider,
  CompleteAddress,
  ContractArtifact,
  createPXEClient,
  Fq,
  Fr,
  PXE,
} from "@aztec/aztec.js"
import { DepositContract } from "../src/artifacts/Deposit.js"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { SANDBOX_URL } from "./constants.js"
import { getKernelAccountWallet } from "../src/kernel/index.js"
import { Salt } from "@aztec/aztec.js/account"
import { EcdsaKAccountContractArtifact } from "../src/artifacts/EcdsaKAccount.js"
import { DefaultAccountContract } from "@aztec/accounts/defaults"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"

// pnpm test test/enqueue_pub_constructor.test.ts

// it("should successfully enqueue pub constructor", async () => {
//   const pxe = createPXEClient(SANDBOX_URL)
//   const deployer = (await getDeployedTestAccountsWallets(pxe))[0]
//   const tx = await DepositContract.deploy(deployer).send().wait()
//   console.log("tx: ", tx!.txHash.toString())
// })

it("should successfully enqueue pub constructor", async () => {
  const pxe = createPXEClient(SANDBOX_URL)
  const key = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  const acc = await (await getEcdsaKAccount(pxe, Fr.random(), key)).deploy().wait()
  console.log("tx: ", acc.txHash.toString())
})

export function getEcdsaKAccount(
  pxe: PXE,
  secretKey: Fr,
  signingPrivateKey: Buffer,
  salt?: Salt,
): Promise<AccountManager> {
  return AccountManager.create(pxe, secretKey, new EcdsaKAccountContract(signingPrivateKey), salt)
}

export class EcdsaKAccountContract extends DefaultAccountContract {
  constructor(private signingPrivateKey: Buffer) {
    super(EcdsaKAccountContractArtifact as ContractArtifact)
  }

  async getDeploymentArgs() {
    const signingPublicKey = await new Ecdsa().computePublicKey(this.signingPrivateKey)
    return [signingPublicKey.subarray(0, 32), signingPublicKey.subarray(32, 64)]
  }

  getAuthWitnessProvider(_address: CompleteAddress): AuthWitnessProvider {
    return new EcdsaKAuthWitnessProvider(this.signingPrivateKey)
  }
}

/** Creates auth witnesses using ECDSA signatures. */
class EcdsaKAuthWitnessProvider implements AuthWitnessProvider {
  constructor(private signingPrivateKey: Buffer) {}

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    const ecdsa = new Ecdsa()
    const signature = await ecdsa.constructSignature(messageHash.toBuffer(), this.signingPrivateKey)
    return Promise.resolve(new AuthWitness(messageHash, [...signature.r, ...signature.s]))
  }
}
