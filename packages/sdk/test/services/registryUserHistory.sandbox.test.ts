/**
 * `readUserL2AddressAt` against freshly deployed registries on the sandbox's anvil: an account that
 * moves rollup keeps the old rollup's address only in the state before the move.
 */
import { beforeAll, describe, expect, it } from "vitest"
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  stringToHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  AccountMetadataRegistryAbi,
  AccountMetadataRegistryBytecode,
  NameRegistryAbi,
  NameRegistryBytecode,
} from "@oxide/l1-contracts"
import { readUserL2AddressAt } from "../../src/services/registryUserResolver.js"

const L1_RPC_URL = process.env.L1_RPC_URL ?? "http://localhost:8545"
// Anvil's accounts 7 and 8: the sandbox publishes from account 0.
const ADMIN = privateKeyToAccount(
  "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356",
)
const USER = privateKeyToAccount(
  "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97",
)

const OLD_ROLLUP = 4248422647n
const NEW_ROLLUP = 2070860440n
const OLD_L2 = `0x${"11".repeat(32)}` as Hex
const NEW_L2 = `0x${"22".repeat(32)}` as Hex
const NAME_HASH = keccak256(stringToHex(`history-${Date.now()}`))
const NO_AUTH = { nonce: 0n, deadline: 0n, signature: "0x" as Hex }

const publicClient = createPublicClient({
  chain: foundry,
  transport: http(L1_RPC_URL),
}) as PublicClient
const wallet = (account: typeof ADMIN) =>
  createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })

async function send(hash: Promise<Hex>) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash: await hash })
  expect(receipt.status).toBe("success")
  return receipt
}

describe("readUserL2AddressAt", () => {
  let nameRegistry: Address
  let metadataRegistry: Address
  let beforeClaim: bigint
  let beforeMove: bigint
  let afterMove: bigint

  beforeAll(async () => {
    const admin = wallet(ADMIN)
    const user = wallet(USER)
    // No domain owner, so a claim needs no domain signature.
    nameRegistry = (
      await send(
        admin.deployContract({
          abi: NameRegistryAbi,
          bytecode: NameRegistryBytecode,
          args: [ADMIN.address, "0x0000000000000000000000000000000000000000"],
        } as never),
      )
    ).contractAddress!
    metadataRegistry = (
      await send(
        admin.deployContract({
          abi: AccountMetadataRegistryAbi,
          bytecode: AccountMetadataRegistryBytecode,
          args: [nameRegistry],
        } as never),
      )
    ).contractAddress!
    const call = (
      client: typeof admin,
      address: Address,
      abi: unknown,
      functionName: string,
      args: unknown[],
    ) => send(client.writeContract({ address, abi, functionName, args } as never))
    await call(admin, nameRegistry, NameRegistryAbi, "updateAccountMetadataRegistry", [
      metadataRegistry,
    ])
    await call(admin, nameRegistry, NameRegistryAbi, "updateRegistrationController", [
      ADMIN.address,
    ])
    beforeClaim = await publicClient.getBlockNumber({ cacheTime: 0 })
    await call(admin, nameRegistry, NameRegistryAbi, "claimName", [
      NAME_HASH,
      USER.address,
      NO_AUTH,
    ])
    // A secp256k1 point: the generator.
    const publicKey = {
      x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
      y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
    }
    await call(user, metadataRegistry, AccountMetadataRegistryAbi, "setUserRecord", [
      USER.address,
      { l2Address: OLD_L2, rollupVersion: OLD_ROLLUP, publicKey, resolverOperator: ADMIN.address },
    ])
    beforeMove = await publicClient.getBlockNumber({ cacheTime: 0 })
    await call(user, metadataRegistry, AccountMetadataRegistryAbi, "updateL2Address", [
      USER.address,
      NEW_L2,
      NEW_ROLLUP,
    ])
    afterMove = await publicClient.getBlockNumber({ cacheTime: 0 })
  })

  const read = (nameHash: Hex, rollupVersion: bigint, block: bigint) =>
    readUserL2AddressAt(
      publicClient,
      nameRegistry,
      metadataRegistry,
      nameHash,
      rollupVersion,
      block,
    )

  it("finds the address the account held before it moved rollup", async () => {
    expect(await read(NAME_HASH, OLD_ROLLUP, beforeMove)).toBe(OLD_L2)
  })

  it("is null for the old rollup after the move", async () => {
    expect(await read(NAME_HASH, OLD_ROLLUP, afterMove)).toBeNull()
  })

  it("finds the address it holds now", async () => {
    expect(await read(NAME_HASH, NEW_ROLLUP, afterMove)).toBe(NEW_L2)
  })

  it("is null before the name was claimed", async () => {
    expect(await read(NAME_HASH, OLD_ROLLUP, beforeClaim)).toBeNull()
  })

  it("is null for a name nobody owns", async () => {
    expect(await read(keccak256(stringToHex("unclaimed")), OLD_ROLLUP, afterMove)).toBeNull()
  })
})
