import { NO_FROM } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { EmbeddedWallet } from "@aztec/wallets/embedded"
import { SerializableContractInstance } from "@aztec/stdlib/contract"
import { computeSiloedPublicInitializationNullifier } from "@aztec/stdlib/hash"
import { OxideAccountFactoryAbi } from "@oxide/l1-contracts"
import { deriveSchnorrSigningKey } from "@oxide/oxide-client/account_keys.js"
import { ClaimFPCContract, claimFpcPasswordHash, getClaimFpcInstance } from "@obsidion/sdk"
import { getContractAddress } from "viem"
import { assertClaimFpcConfigMatches } from "./claimFpcConfig.js"
import { validateFactoryOnChain } from "./accountFactory.js"
import { assertDesiredClaimFpcInput } from "./desiredInput.js"
import { prepareDesiredFrontend, type DesiredFrontendInput } from "./desiredPreflight.js"

export interface DesiredClaimFpcInput extends DesiredFrontendInput {
  operation: "inspect" | "deploy" | "configure"
  salt: string
  passwordHash: string
  operator: { address: string; salt: string }
}

export async function manageDesiredClaimFpc(
  input: DesiredClaimFpcInput,
  password: string,
  operatorSecret?: string,
) {
  assertDesiredClaimFpcInput(input)
  const { result, artifact, intended, node, address, l1, factory } = await prepareDesiredFrontend(
    input,
  )
  const passwordHash = await claimFpcPasswordHash(password)
  if (passwordHash.toString() !== input.passwordHash) {
    throw new Error("The ClaimFPC password differs from its reviewed public hash")
  }
  const salt = Fr.fromHexString(input.salt)
  const expected = await getClaimFpcInstance(artifact, passwordHash, salt)
  if (!expected.address.equals(address))
    throw new Error("The ClaimFPC instantiation differs from the reviewed address")
  const read = async () => {
    const live = await node.getContract(address)
    if (
      live &&
      !new SerializableContractInstance(live)
        .toBuffer()
        .equals(new SerializableContractInstance(expected).toBuffer())
    ) {
      throw new Error("The live ClaimFPC instance differs from the reviewed instantiation")
    }
    const initialized = Boolean(
      await node.getNullifierMembershipWitness(
        "latest",
        await computeSiloedPublicInitializationNullifier(address),
      ),
    )
    if (initialized) {
      const stored = await node.getPublicStorageAt(
        "latest",
        address,
        ClaimFPCContract.storage.password_hash.slot,
      )
      if (!stored.equals(passwordHash)) throw new Error("The live ClaimFPC password hash differs")
    }
    return { published: Boolean(live), initialized }
  }
  const before = await read()
  if (input.operation === "inspect" && !before.initialized) {
    return { ...result, ...before, configurationHash: null }
  }
  const wallet = await EmbeddedWallet.create(node, { ephemeral: true })
  try {
    const contract = ClaimFPCContract.at(address, artifact, wallet)
    await wallet.registerContract(expected, artifact)
    const readConfiguration = async (initialized: boolean): Promise<string | null> => {
      if (
        !initialized ||
        !(await contract.methods.is_configured().simulate({ from: NO_FROM })).result
      )
        return null
      const actual = (await contract.methods.get_config().simulate({ from: NO_FROM })).result
      assertClaimFpcConfigMatches(
        intended.config as unknown as Record<string, unknown>,
        actual as Record<string, unknown>,
        address,
      )
      return result.configurationHash
    }
    const configurationBefore = await readConfiguration(before.initialized)
    if (input.operation !== "inspect") {
      if (!operatorSecret) throw new Error("The reviewed L2 operator key is unavailable")
      const secret = Fr.fromHexString(operatorSecret)
      const operator = await wallet.createSchnorrAccount(
        secret,
        Fr.fromHexString(input.operator.salt),
        deriveSchnorrSigningKey(secret),
      )
      if (operator.address.toString() !== input.operator.address)
        throw new Error("The L2 operator differs from the reviewed account")
      await validateFactoryOnChain(l1, factory, result.chainId)
      const implementation = await l1.readContract({
        address: factory,
        abi: OxideAccountFactoryAbi,
        functionName: "implementation",
      })
      if (
        implementation.toLowerCase() !==
        getContractAddress({ from: factory, nonce: 1n }).toLowerCase()
      ) {
        throw new Error("The live factory implementation differs from the reviewed prediction")
      }
      if (input.operation === "deploy" && (!before.published || !before.initialized)) {
        const deploy = ClaimFPCContract.deploy(wallet, artifact, passwordHash, {
          salt,
          universalDeploy: true,
        })
        if (!(await deploy.getInstance()).address.equals(address))
          throw new Error("The ClaimFPC deploy method differs from the plan")
        await deploy.send({ from: operator.address, skipInstancePublication: before.published })
      }
      if (input.operation === "configure") {
        if (!before.published || !before.initialized)
          throw new Error("Publish and initialize ClaimFPC before configuring it")
        if (configurationBefore === null) {
          await contract.methods
            .configure(password, intended.config)
            .send({ from: operator.address })
        }
      }
    }
    const after = await read()
    const configurationHash = await readConfiguration(after.initialized)
    return { ...result, ...after, configurationHash }
  } finally {
    await wallet.stop()
  }
}
