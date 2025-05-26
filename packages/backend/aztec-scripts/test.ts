import {
  AztecAddress,
  createAztecNodeClient,
  createPXEClient,
  FeeJuicePaymentMethod,
  Fq,
  NoirCompiledContract,
  PXE,
  type SendMethodOptions,
  SentTx,
  waitForPXE,
} from "@aztec/aztec.js"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { TokenContract, TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import { TokenBlacklistContractArtifact } from "@aztec/noir-contracts.js/TokenBlacklist"
import { ContractArtifactSchema, loadContractArtifact } from "@aztec/stdlib/abi"
import { computeArtifactHash } from "@aztec/stdlib/contract"
import {
  EmailRegistryContract,
  getObsidionDeployerFPCWallet,
  WebauthnModuleContract,
  WebauthnModuleContractArtifact,
  DevModuleContractArtifact,
  EmailRegistryContractArtifact,
  IdentityRegistryContractArtifact,
  ObsidionDeployerFPCContractArtifact,
  AccountEscrowContractArtifact,
  KernelAccountContractArtifact,
} from "@obsidion/kernel"
import { TokenContractArtifact as MonorepoTokenContractArtifact } from "@aztec/noir-contracts.js/Token"
// node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ./aztec-scripts/test.ts

const PXE_URL = "http://localhost:8080"
// const PXE_URL = "https://pxe.obsidion.xyz"
const client = createPXEClient(PXE_URL)

// const node = createAztecNodeClient("http://localhost:8080")
const node = createAztecNodeClient("https://full-node.alpha-testnet.aztec.network")

async function getFirstBlock() {
  console.log("Waiting for PXE...")
  await waitForPXE(client)

  console.log("Getting first block...")
  const firstBlock = await client.getBlock(1)
  if (!firstBlock) {
    throw new Error("First block not found")
  }

  console.log("hash: ", (await firstBlock.hash()).toString())
}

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
    // {
    //   artifact: ObsidionDeployerFPCContractArtifact,
    //   name: "obsidionDeployerFPC",
    //   address: AztecAddress.fromString(
    //     "0x2fe01a457da0c29a3a54a4b5cd5075eb6a7b76a3fcd648fa08dc61e25b170dec",
    //   ),
    // },
    // {
    //   artifact: TokenContractArtifact,
    //   name: "token",
    //   address: AztecAddress.fromString(
    //     "0x1e752fca82ec7ed2f24369ecaeb6d6a2bc26359156620fc2670e259ef1873562",
    //   ),
    // },
    // {
    //   artifact: MonoTokenBlacklistContractArtifact,
    //   name: "monorepoToken",
    // },
    // {
    //   address: AztecAddress.ZERO,
    //   artifact: AccountEscrowContractArtifact,
    //   name: "accountEscrow",
    // },
    // {
    //   address: AztecAddress.ZERO,
    //   artifact: KernelAccountContractArtifact,
    //   name: "kernelAccount",
    // },
    // {
    //   address: AztecAddress.ZERO,
    //   artifact: MonorepoTokenContractArtifact,
    //   name: "monorepoToken",
    // },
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
    // const compiledArtifact = contract.artifact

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

export async function getArtifactHashByAddress() {
  const instance = await node.getContract(
    AztecAddress.fromString("0x25d7f3c7521eee31fabc40f2f8ac0266846ff4b6a050091802f4faaa9abb2000"),
  )
  if (!instance) {
    throw new Error("Contract not found")
  }

  const classId = instance.currentContractClassId

  const contractClass = await node.getContractClass(classId)
  if (!contractClass) {
    throw new Error("Contract class not found")
  }

  console.log("contractClass.artifactHash: ", contractClass.artifactHash)

  const artifact = TokenContractArtifact
  const artifactHash = await computeArtifactHash(artifact)

  if (artifactHash.toString() !== contractClass.artifactHash.toString()) {
    throw new Error("Artifact hash mismatch")
  }
}

// getFirstBlock()

// 0x1bf729d6820c7353a18c2da120b9f2155fd319aa6e563ed03ba0bf17297e539c

export async function getContracts() {
  const contracts = await node.getContract(
    AztecAddress.fromString("0x0efd8970ffdfb19e1373fe2b3b2bb14ff395c4c6ea4833494bc2b8ffc1c86b36"),
  )
  console.log("contracts: ", contracts)
}

// getContracts()

export async function fetchETHBalance() {
  const account = await getObsidionDeployerFPCWallet(
    client,
    node,
    AztecAddress.fromString("0x070a5ba43a5798ce9db97b7d8a6405139521fdcc6dedbe96ef55b22c55da0fbd"),
    Fq.fromString("0x0ed7685e943c17d1621a54d06711abd8ad4239ba42c0864cd081a2a878ccc04f"),
  )

  const tokenContract = await TokenContract.at(
    AztecAddress.fromString("0x0aa9d3c542203df2a1975b1924ab94b96b55c6389112150ca8f9406253ec84c3"),
    account,
  )

  const balance = await tokenContract.methods
    .balance_of_private(
      AztecAddress.fromString("0x0aa9d3c542203df2a1975b1924ab94b96b55c6389112150ca8f9406253ec84c3"),
    )
    .simulate()
  console.log("balance: ", balance)
}

// fetchETHBalance()

export async function send_in_private() {
  const account = await getObsidionDeployerFPCWallet(
    client,
    node,
    AztecAddress.fromString("0x070a5ba43a5798ce9db97b7d8a6405139521fdcc6dedbe96ef55b22c55da0fbd"),
    Fq.fromString("0x0ed7685e943c17d1621a54d06711abd8ad4239ba42c0864cd081a2a878ccc04f"),
  )

  const tokenContract = await TokenContract.at(
    AztecAddress.fromString("0x0aa9d3c542203df2a1975b1924ab94b96b55c6389112150ca8f9406253ec84c3"),
    account,
  )

  const tx = await tokenContract.methods
    .transfer_in_private(
      account.getAddress(),
      AztecAddress.fromString("0x0aa9d3c542203df2a1975b1924ab94b96b55c6389112150ca8f9406253ec84c3"),
      BigInt(1e18),
      0,
    )
    .send()
    .wait()

  console.log("tx: ", tx)
}

export async function getBlock() {
  console.log("Waiting for PXE...")
  await waitForPXE(client)

  console.log("Getting first block...")
  const blockNumber = await client.getBlockNumber()
  if (!blockNumber) {
    throw new Error("First block not found")
  }

  console.log("blockNumber: ", blockNumber)
}

// getBlock()

export async function getObsidionDeployerInfo() {
  const account = await getObsidionDeployerFPCWallet(
    client,
    node,
    AztecAddress.fromString("0x13caed4a521e8f8b7903c34cd844375f8467cf6ff760abfc752bab37d657d4ae"),
    Fq.fromString("0x2cd3996a3397d03cdb371071891c2bcd686997ccac1530f8ceb3be61158c15e9"),
  )

  const contractMetadata = await client.getContractMetadata(account.getAddress())
  console.log("contractMetadata: ", contractMetadata)

  if (!contractMetadata || !contractMetadata.contractInstance?.currentContractClassId) {
    throw new Error("Contract metadata not found")
  }

  const pubkeyStr = contractMetadata.contractInstance.publicKeys.toString()
  console.log("pubkeyStr: ", pubkeyStr)

  const contractClass = await client.getContractClassMetadata(
    contractMetadata.contractInstance.currentContractClassId,
  )
  console.log("contractClass: ", contractClass)
}

export async function getTokenInfo() {
  const contractMetadata = await client.getContractMetadata(
    AztecAddress.fromString("0x106815fd6d951c3a3e15c588ca01f33336ac04dc37cb8d3d67e41a57a275f3d6"),
  )
  console.log("contractMetadata: ", contractMetadata)

  if (!contractMetadata || !contractMetadata.contractInstance?.currentContractClassId) {
    throw new Error("Contract metadata not found")
  }

  const contractClass = await client.getContractClassMetadata(
    contractMetadata.contractInstance.currentContractClassId,
  )
  console.log("contractClass: ", contractClass)
}

export async function getAccountInfo() {
  const contractMetadata = await client.getContractMetadata(
    AztecAddress.fromString("0x0664bce8aeca0ad786a93f8a12f225be0add4d6c121dc78cc139302eb8f371bb"),
  )
  console.log("contractMetadata: ", contractMetadata)

  if (
    !contractMetadata ||
    !contractMetadata.contractInstance ||
    !contractMetadata.contractInstance?.currentContractClassId
  ) {
    const contract = await node.getContract(
      AztecAddress.fromString("0x0664bce8aeca0ad786a93f8a12f225be0add4d6c121dc78cc139302eb8f371bb"),
    )
    console.log("contract: ", contract)
    const pubkeyStr = contract?.publicKeys.toString()
    console.log("pubkeyStr: ", pubkeyStr)

    if (!contract) {
      throw new Error("Contract not found")
    }
    const contractClass = await node.getContractClass(contract.currentContractClassId)
    console.log("contractClass: ", contractClass)
  } else {
    const pubkeyStr = contractMetadata.contractInstance.publicKeys.toString()
    console.log("pubkeyStr: ", pubkeyStr)
    const contractClass = await client.getContractClassMetadata(
      contractMetadata.contractInstance.currentContractClassId,
    )
    console.log("contractClass: ", contractClass)
  }
}

// getObsidionDeployerInfo()

// async function getPXEAndNodeInfo() {
//   console.log("Waiting for PXE...")
//   await waitForPXE(client)

//   console.log("Getting first block...")
//   const nodeInfo = await client.getNodeInfo()
//   if (!nodeInfo) {
//     throw new Error("First block not found")
//   }

//   console.log("nodeInfo: ", nodeInfo)

//   const pxeInfo = await client.getPXEInfo()
//   if (!pxeInfo) {
//     throw new Error("PXE not found")
//   }

//   console.log("pxeInfo: ", pxeInfo)
// }

// getPXEAndNodeInfo()

// async function getNetworkId() {
//   console.log("Waiting for PXE...")
//   await waitForPXE(client)

//   console.log("Getting first block...")
//   const block = await client.getBlock(1)
//   if (!block) {
//     throw new Error("First block not found")
//   }

//   console.log("first hash: ", (await block.hash()).toString())
// }

// getNetworkId()

// async function getContractMetadata() {
//   console.log("Waiting for PXE...")
//   await waitForPXE(client)

//   console.log("Getting first block...")
//   const contractMetadata = await client.getContractMetadata(
//     AztecAddress.fromString("0x09c30e14977c68af5cc74eae7074b2a26fa3b77308517451b5ded82fd6b8ca61"),
//   )
//   if (!contractMetadata) {
//     throw new Error("First block not found")
//   }

//   console.log("contractMetadata: ", contractMetadata)
// }

// getContractMetadata()

// async function calculateTokenArtifact() {
//   const artifact = TokenContractArtifact
//   const artifactHash = await computeArtifactHash(artifact)
//   console.log("artifactHash: ", artifactHash.toString())

//   const stringified = JSON.stringify(artifact)

//   // const parsed = JSON.parse(stringified)
//   const parsed = ContractArtifactSchema.parse(JSON.parse(stringified))

//   const hash = await computeArtifactHash(parsed)
//   console.log("hash: ", hash.toString())
// }

// // calculateTokenArtifact()

// async function getFunctionName() {
//   const address = AztecAddress.fromString(
//     "0x1005648a13b75d98816ae869a5ac19bb5c008da76c37c811e5663c6dcb491eed",
//   )
//   const selector = Fr.fromString("0x2a6e303d")
//   const functionName = "transfer_in_private"
//   const artifact = TokenContractArtifact

//   const parameters = artifact.functions.find((f) => f.name === functionName)?.parameters
//   console.log("parameters: ", parameters)

//   if (!parameters) {
//     throw new Error("Parameters not found")
//   }

//   const functionSelector = await FunctionSelector.fromNameAndParameters(functionName, parameters)
//   console.log("functionSelector: ", functionSelector.toString())
// }

// getFunctionName()

// async function isAuthenticatorEnabled() {
//   console.log("Waiting for PXE...")
//   await waitForPXE(client)

//   const account = await getObsidionDeployerFPCWallet(
//     client,
//     AztecAddress.fromString("0x17ed960b40991e00124e6ae4103ccab2f6252020bc5989acdefa3d932f3a98a0"),
//     Fq.fromString("0x178ed2a92a28e9e27df5f3cae20e9c224ab6a3fc3ceaf33668872ac5d1cef21f"),
//   )

//   const kernelContract = await KernelAccountContract.at(
//     AztecAddress.fromString("0x196388555bf4164ec7939fc384133a174dbb322ea2c3079583bdcabe3dabe31e"),
//     account,
//   )

//   const isInstalled = await kernelContract.methods
//     .is_authenticator_enabled(
//       // AztecAddress.fromString("0x2908d7559ed6932a6857b3e677ce8741fb728efcac95843bcf839b94d121f4c8"),
//       // AztecAddress.fromString("0x1d7b73fa8a705caa66dc944acb424744af81ba4a6c633e172810895ee28ac366"),
//       // AztecAddress.fromString("0x0984cab474f13b505f885e4d0ec12e59a8f15aec6507198a55077af41c38ae65"),
//       AztecAddress.fromString("0x237e8c2b627cb8b7b83c946d0ae669782ed20f5c5a8b53d167bd9d8aa96a83e5"),
//     )
//     .simulate()

//   console.log("isInstalled: ", isInstalled)
// }

// isAuthenticatorEnabled()

// async function seeGas() {
//   const account = await getObsidionDeployerFPCWallet(
//     client,
//     AztecAddress.fromString("0x17ed960b40991e00124e6ae4103ccab2f6252020bc5989acdefa3d932f3a98a0"),
//     Fq.fromString("0x178ed2a92a28e9e27df5f3cae20e9c224ab6a3fc3ceaf33668872ac5d1cef21f"),
//   )

//   const tokenContract = await TokenContract.at(
//     AztecAddress.fromString("0x131b4d02b60b399f6bf7fd751759d8165bdd77ecaee925e6bc97f68e3caa3225"),
//     account,
//   )

//   const feeJuiceContract = await FeeJuiceContract.at(
//     AztecAddress.fromString("0x0000000000000000000000000000000000000000000000000000000000000005"),
//     account,
//   )

//   const balanceBefore = await feeJuiceContract.methods
//     .balance_of_public(account.getAddress())
//     .simulate()
//   console.log("balanceBefore: ", balanceBefore)

//   const gasSettings = GasSettings.default({
//     maxFeesPerGas: await client.getCurrentBaseFees(),
//   })
//   const paymentMethod = new FeeJuicePaymentMethod(
//     AztecAddress.fromString("0x17ed960b40991e00124e6ae4103ccab2f6252020bc5989acdefa3d932f3a98a0"),
//   )
//   const options: SendMethodOptions = {
//     fee: { paymentMethod, gasSettings },
//   }

//   options.fee?.paymentMethod?.getAsset

//   console.log("<<<<<< creating... >>>>>>")
//   const txReq = await tokenContract.methods
//     .mint_to_private(account.getAddress(), account.getAddress(), BigInt(30e18))
//     .create({ ...options })

//   console.log("gasSettings.gasLimits: ", txReq.txContext.gasSettings.gasLimits)
//   console.log("maxFeesPerGas: ", txReq.txContext.gasSettings.maxFeesPerGas)
//   console.log("maxPriorityFeesPerGas: ", txReq.txContext.gasSettings.maxPriorityFeesPerGas)
//   console.log("teardownGasLimits: ", txReq.txContext.gasSettings.teardownGasLimits)
//   console.log("getFeeLimit: ", txReq.txContext.gasSettings.getFeeLimit())
//   console.log("getSize: ", txReq.txContext.gasSettings.getSize())

//   console.log("<<<<<< simulating... >>>>>>")
//   const simulatedTx = await account.simulateTx(
//     txReq,
//     true, // simulatePublic
//   )

//   console.log("simulatedTx.gasUsed.publicGas: ", simulatedTx.gasUsed.publicGas)
//   console.log("simulatedTx.gasUsed.teardownGas: ", simulatedTx.gasUsed.teardownGas)
//   console.log("simulatedTx.gasUsed.totalGas: ", simulatedTx.gasUsed.totalGas)

//   console.log("<<<<<< proving... >>>>>>")
//   const tx = await account.proveTx(txReq, simulatedTx.privateExecutionResult)

//   console.log("<<<<<< sending... >>>>>>")
//   const txHash = await new SentTx(account, account.sendTx(tx.toTx())).getTxHash()
//   const txHashStr = txHash.toString()
//   console.log("txHashStr: ", txHashStr)

//   // wait 30 seconds to wait for the tx to be included in a block
//   await new Promise((resolve) => setTimeout(resolve, 30000))

//   const balanceAfter = await feeJuiceContract.methods
//     .balance_of_public(account.getAddress())
//     .simulate()
//   console.log("balanceAfter: ", balanceAfter)

//   console.log("balanceAfter - balanceBefore: ", balanceAfter - balanceBefore)
// }

// seeGas()

/*

balanceBefore:  9999999999999946244774161316920n
<<<<<< creating... >>>>>>
gasSettings.gasLimits:  Gas { daGas=1000000000 l2Gas=1000000000 }
maxFeesPerGas:  GasFees { feePerDaGas=0x0000000000000000000000000000000000000000000000000000000000000000 feePerL2Gas=0x0000000000000000000000000000000000000000000000000000000c9bce0c32 }
maxPriorityFeesPerGas:  GasFees { feePerDaGas=0x0000000000000000000000000000000000000000000000000000000000000000 feePerL2Gas=0x0000000000000000000000000000000000000000000000000000000000000000 }
teardownGasLimits:  Gas { daGas=6000000 l2Gas=6000000 }
getFeeLimit:  Fr<0x000000000000000000000000000000000000000000000002ef8829b371b37400>
getSize:  144
<<<<<< simulating... >>>>>>
simulatedTx.gasUsed.publicGas:  Gas { daGas=12800 l2Gas=202305 }
simulatedTx.gasUsed.teardownGas:  Gas { daGas=0 l2Gas=0 }
simulatedTx.gasUsed.totalGas:  Gas { daGas=13824 l2Gas=248161 }
<<<<<< proving... >>>>>>
<<<<<< sending... >>>>>>
txHashStr:  0x14d3230ed1ae6992f826810b411887c3c3637036bd550775d911f1235e01a969
balanceAfter:  9999999999999932805967701646150n
balanceAfter - balanceBefore:  -13438806459670770n

transactionFee = maxInclusionFee + (DA gas consumed * feePerDaGas) + (L2 gas consumed * feePerL2Gas)
(13824 * 0) + (248161 * 54153579570) 


does this behave differently on devnet and sandbox...?
*/
