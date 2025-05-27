import {
  AztecAddress,
  createAztecNodeClient,
  loadContractArtifact,
  NoirCompiledContract,
} from "@aztec/aztec.js"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { describe, it } from "vitest"
import {
  AccountEscrowContractArtifact,
  KernelAccountContractArtifact,
  WebauthnModuleContractArtifact,
  DevModuleContractArtifact,
  EmailRegistryContractArtifact,
  IdentityRegistryContractArtifact,
  ObsidionDeployerFPCContractArtifact,
} from "../src/target/index.ts"
import { TokenContractArtifact as MonorepoTokenContractArtifact } from "@aztec/noir-contracts.js/Token"

const node = createAztecNodeClient("https://full-node.alpha-testnet.aztec.network")

// pnpm test scripts/uploadArtifacts.test.ts

export async function uploadArtifacts() {
  const artifactRegistryURL = "https://registry.obsidion.xyz/artifacts"
  const contracts = [
    {
      artifact: WebauthnModuleContractArtifact,
      name: "webauthnModule",
      address: AztecAddress.fromString(
        "0x0150ca41abef8cf86a912a00572536dbc61733f33bbcaf622ce0a9f5ca68cfa0",
      ),
    },
    {
      artifact: DevModuleContractArtifact,
      name: "devModule",
      address: AztecAddress.fromString(
        "0x179d22ce568f0bb9ce1017b748ec9f7a1e70fb2ab30dff81c8f84420a50e17ef",
      ),
    },
    {
      artifact: EmailRegistryContractArtifact,
      name: "emailRegistry",
      address: AztecAddress.fromString(
        "0x1472cba2ec17626d93d5c8a9332a5c410a90ff9d3c551a16e574b20da909eba9",
      ),
    },
    {
      artifact: IdentityRegistryContractArtifact,
      name: "identityRegistry",
      address: AztecAddress.fromString(
        "0x19821680e1966a190828f91f725a0ecffe40c0b37a9469dd421e6ace25590437",
      ),
    },
    {
      artifact: ObsidionDeployerFPCContractArtifact,
      name: "obsidionDeployerFPC",
      address: AztecAddress.fromString(
        "0x2fe01a457da0c29a3a54a4b5cd5075eb6a7b76a3fcd648fa08dc61e25b170dec",
      ),
    },
    {
      address: AztecAddress.ZERO,
      artifact: AccountEscrowContractArtifact,
      name: "accountEscrow",
    },
    {
      address: AztecAddress.ZERO,
      artifact: KernelAccountContractArtifact,
      name: "kernelAccount",
    },
    {
      address: AztecAddress.ZERO,
      artifact: MonorepoTokenContractArtifact,
      name: "monorepoToken",
    },
  ]
  for (const contract of contracts) {
    // const artifactHash = await computeArtifactHash(contract.artifact)
    // console.log("contract: ", contract.name)
    // console.log("artifactHash: ", artifactHash.toString())
    const address = contract.address
    if (address.toString() !== AztecAddress.ZERO.toString()) {
      const instance = await node.getContract(address)

      if (instance) {
        const contractClass = await node.getContractClass(instance.currentContractClassId)

        console.log("contract: ", contract.name)
        console.log("contractClass?.artifactHash: ", contractClass?.artifactHash.toString())
      }
    }

    const compiledArtifact = loadContractArtifact(contract.artifact as NoirCompiledContract)
    console.log("artifact hash: ", (await computeArtifactHash(compiledArtifact)).toString())

    const response = await request({
      method: "POST",
      url: artifactRegistryURL,
      body: compiledArtifact,
    })
    console.log("response: ", response)
  }
}

async function request({ url, method, body }: { url: string; method: string; body?: unknown }) {
  const response = await fetch(url, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      "Content-Type": "application/json",
    },
  })
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${url}: ${response.status} ${
        response.statusText
      } | ${await response.text()}`,
    )
  }
  return await response.json()
}

describe("Script", async () => {
  it("script", async () => {
    await uploadArtifacts()
  })
})
