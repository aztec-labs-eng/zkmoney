import { readFileSync } from "node:fs"
import { createPublicClient, createWalletClient, http, defineChain, type Address, keccak256, parseAbi } from "viem"
import { addBeneficiary, readDomainOwner, readRegistrationController, readIsBeneficiary } from "@oxide/l1-contracts"
import { createKmsAccount } from "../account-service/src/signers/kmsAccount.js"

try {
  const input = JSON.parse(readFileSync(process.argv[2], "utf8"))
  if (!["inspect", "apply"].includes(input.operation)) throw new Error("Invalid allowlist operation")
  const account = await createKmsAccount({ keyArn: input.keyArn, region: input.region })
  if (account.address.toLowerCase() !== input.address.toLowerCase())
    throw new Error("KMS signer differs from the reviewed domain owner")
  const rpc = process.env.DESIRED_L1_RPC_URL!
  const chain = defineChain({
    id: Number(input.chainId),
    name: "Reviewed deployment",
    nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  })
  const client = createPublicClient({ chain, transport: http(rpc) })
  if (String(await client.getChainId()) !== input.chainId) throw new Error("RPC chain differs")
  if (input.operation === "inspect") {
    console.log(
      `DESIRED_SIGNER=${JSON.stringify({
        address: account.address.toLowerCase(),
        keyArn: input.keyArn,
      })}`,
    )
    process.exit(0)
  }
  const registry = input.registry as Address
  const pointer = await readRegistrationController(client, registry)
  const controller = input.controller as Address
  if (input.previousController) {
    const previous = input.previousController
    const code = await client.getCode({ address: previous.address })
    if (
      !code ||
      keccak256(code).toLowerCase() !== previous.codeHash ||
      (pointer.toLowerCase() !== previous.address && pointer.toLowerCase() !== controller.toLowerCase())
    )
      throw new Error("The reviewed previous controller changed")
    const abi = parseAbi([
      "function NAME_REGISTRY() view returns (address)",
      "function LEGACY_CONTROLLER() view returns (address)",
    ])
    if (
      (await client.readContract({ address: controller, abi, functionName: "NAME_REGISTRY" })).toLowerCase() !==
        registry.toLowerCase() ||
      (await client.readContract({ address: controller, abi, functionName: "LEGACY_CONTROLLER" })).toLowerCase() !==
        previous.address
    )
      throw new Error("The replacement controller is not compatible with this transition")
  } else if (pointer.toLowerCase() !== controller.toLowerCase()) throw new Error("The registration controller changed")
  if (
    controller.toLowerCase() !== input.controller.toLowerCase() ||
    (await readDomainOwner(client, registry)).toLowerCase() !== account.address.toLowerCase()
  )
    throw new Error("The registry authority differs from the reviewed call")
  if (!(await readIsBeneficiary(client, controller, input.funder))) {
    const code = await client.getCode({ address: input.funder })
    if (!code || code === "0x") throw new Error("The reviewed funder is not deployed")
    const wallet = createWalletClient({ account, chain, transport: http(rpc) })
    await addBeneficiary(wallet, client, controller, input.funder)
  }
  if (!(await readIsBeneficiary(client, controller, input.funder)))
    throw new Error("The funder is not allowlisted after the transaction")
  console.log("The reviewed funder is allowlisted")
} catch {
  console.error("The reviewed KMS funder allowlist operation failed. Check the on-chain beneficiary before retrying.")
  process.exitCode = 1
}
