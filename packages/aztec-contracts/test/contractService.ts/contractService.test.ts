//test to make account, simulate the load of the pxe

import { beforeAll, describe, expect, it } from "vitest";
import { ContractService } from "../../src/artifacts/ContractService";
import { AztecNode, createAztecNodeClient, createPXEClient, makeFetch } from "@aztec/aztec.js";
import { PXE } from "@aztec/aztec.js";


//command to start a pxe that is connected to testnet node
// aztec start --port 8081 --pxe --pxe.nodeUrl=https://aztec-alpha-testnet-fullnode.zkv.xyz --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io


describe("Contract Service Tests", () => {

  let contractService: ContractService
  let pxe: PXE
  let node: AztecNode


  const NODE_URL = "https://aztec-alpha-testnet-fullnode.zkv.xyz"
  const REGISTRY_URL = "https://registry.obsidion.xyz/addresses"
  const ARTIFACTS_URL = "https://artifacts.obsidion.xyz/contracts"
  const PXE_URL = "http://localhost:8081"

  const NETWORK_TYPE = "testnet"

  const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)


  beforeAll(async () => {
    //initialize the pxe and node
    pxe = createPXEClient(PXE_URL)
    node = createAztecNodeClient(NODE_URL, {}, fetch)

    contractService = ContractService.getInstance(node, pxe, NETWORK_TYPE)


  })

  it("should create a contract service instance", async () => {
    expect(contractService).toBeDefined()
  })

  it("gets the active network", async () => {
    const network = contractService.getActiveNetwork()
    console.log("network", network)
    expect(network).toBe(NETWORK_TYPE)
  })

  it("gets the node url", async () => {
    const nodeUrl = contractService.getNodeUrl()
    console.log("nodeUrl", nodeUrl)
    expect(nodeUrl).toBe(NODE_URL)
  })
  
  



})