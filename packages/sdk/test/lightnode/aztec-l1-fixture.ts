// Writes fixtures/aztec-l1.json: Aztec's L1 contracts deployed into an L1 sim as `aztec start --local-network`
// deploys them on anvil (its test accounts and sponsored FPC funded at genesis), with the deployment's addresses and
// rollup version, for the light node to restore (l1.ts). Rerun it after an Aztec version bump:
//
//   cd packages/sdk && npx tsx test/lightnode/aztec-l1-fixture.ts [out.json]
import { writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { getInitialTestAccountsData } from "@aztec-labs/accounts/testing"
import { getL1ContractsConfigEnvVars } from "@aztec-labs/ethereum/config"
import { deployAztecL1Contracts } from "@aztec-labs/ethereum/deploy-aztec-l1-contracts"
import { getVKTreeRoot } from "@aztec-labs/noir-protocol-circuits-types/vk-tree"
import { protocolContractsHash } from "@aztec-labs/protocol-contracts"
import { getGenesisValues } from "@aztec-labs/world-state/testing"
import { ANVIL_KEYS, L1Chain, createL1Provider, serveHttp } from "@obsidion/l1-sim"
import { getSponsoredFPCAddress } from "../../src/feePaymentMethod/sponsored_fpc.js"

const out = process.argv[2] ?? new URL("./fixtures/aztec-l1.json", import.meta.url).pathname

const funded = [
  ...(await getInitialTestAccountsData()).map((account) => account.address),
  await getSponsoredFPCAddress(),
]
const { genesisArchiveRoot, fundingNeeded } = await getGenesisValues(funded)

const chain = await L1Chain.create({ hardfork: "osaka" })
const server = await serveHttp(createL1Provider(chain), 0)
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
const deployed = await deployAztecL1Contracts(url, ANVIL_KEYS[0]!, 31337, {
  ...getL1ContractsConfigEnvVars(),
  vkTreeRoot: getVKTreeRoot(),
  protocolContractsHash,
  genesisArchiveRoot,
  feeJuicePortalInitialBalance: fundingNeeded,
  aztecTargetCommitteeSize: 0,
  slasherEnabled: false,
  realVerifier: false,
} as Parameters<typeof deployAztecL1Contracts>[3])
const addresses = Object.fromEntries(
  Object.entries(deployed.l1ContractAddresses).map(([name, address]) => [name, String(address)]),
)
writeFileSync(
  out,
  JSON.stringify({
    addresses,
    rollupVersion: Number(deployed.rollupVersion),
    snapshot: chain.dump(),
  }),
)
console.log(
  `wrote ${out}: L1 head ${chain.head.header.number}, rollup version ${deployed.rollupVersion}`,
)
server.close()
process.exit(0)
