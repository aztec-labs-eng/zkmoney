import {
  AztecAddress,
  createAztecNodeClient,
  loadContractArtifact,
  NoirCompiledContract,
} from "@aztec/aztec.js"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import { describe, it } from "vitest"
// import TokenDripperContractArtifact from "./dripper-Dripper.json"
// import TokenContractArtifact from "./token_contract-Token.json"
import ObsidionDeployerFPCContractArtifact from "../src/artifacts/target/obsidion_deployer_fpc/obsidion_deployer_fpc-ObsidionDeployerFPC.json"
const node = createAztecNodeClient("https://https://aztec-testnet-fullnode.zkv.xyz")

// pnpm test scripts/uploadArtifacts.test.ts

export async function uploadArtifacts() {
  const artifactRegistryURL = "https://registry.obsidion.xyz/artifacts"
  const contracts = [
    // {
    //   artifact: WebauthnModuleContractArtifact,
    //   name: "webauthnModule",
    //   address: AztecAddress.fromString(
    //     "0x0150ca41abef8cf86a912a00572536dbc61733f33bbcaf622ce0a9f5ca68cfa0",
    //   ),
    // },
    // {
    //   artifact: DevModuleContractArtifact,
    //   name: "devModule",
    //   address: AztecAddress.fromString(
    //     "0x179d22ce568f0bb9ce1017b748ec9f7a1e70fb2ab30dff81c8f84420a50e17ef",
    //   ),
    // },
    // {
    //   artifact: EmailRegistryContractArtifact,
    //   name: "emailRegistry",
    //   address: AztecAddress.fromString(
    //     "0x1472cba2ec17626d93d5c8a9332a5c410a90ff9d3c551a16e574b20da909eba9",
    //   ),
    // },
    // {
    //   artifact: IdentityRegistryContractArtifact,
    //   name: "identityRegistry",
    //   address: AztecAddress.fromString(
    //     "0x1d9e384fbca397bc04508758e1811dbac74a83da28a2565ccb130c854d5c7040",
    //   ),
    // },
    // {
    //   artifact: ObsidionDeployerFPCContractArtifact,
    //   name: "obsidionDeployerFPC",
    //   address: AztecAddress.fromString(
    //     "0x2fe01a457da0c29a3a54a4b5cd5075eb6a7b76a3fcd648fa08dc61e25b170dec",
    //   ),
    // },
    // {
    //   address: AztecAddress.ZERO,
    //   artifact: AccountEscrowContractArtifact,
    //   name: "accountEscrow",
    // },
    // {
    //   address: AztecAddress.ZERO,
    //   artifact: ObsidionAccountContractArtifact,
    //   name: "obsidionAccount",
    // },
    // {
    //   address: AztecAddress.ZERO,
    //   artifact: MonorepoTokenContractArtifact,
    //   name: "monorepoToken",
    // },

    // {
    //   artifact: TokenContractArtifact,
    //   name: "token",
    //   address: AztecAddress.ZERO,
    // },
    // {
    //   artifact: TokenDripperContractArtifact,
    //   name: "tokenDripper",
    //   address: AztecAddress.ZERO,
    // },
    {
      artifact: ObsidionDeployerFPCContractArtifact,
      name: "obsidionDeployerFPC",
      address: AztecAddress.fromString(
        "0x1ab7ebf539a9fef642fab871fb8da1516d1843947284458853a0b212672e6d3d",
      ),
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
