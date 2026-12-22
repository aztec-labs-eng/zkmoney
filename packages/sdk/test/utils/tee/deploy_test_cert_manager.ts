import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import type { EthAddress } from "@aztec-labs/foundation/eth-address"

import { TestCertManagerAbi, TestCertManagerBytecode } from "@oxide/l1-contracts/artifacts.js"

import type { Hex } from "viem"

import type { RootArgs } from "./gen_test_attestation.js"

export type TestCertManagerRootArgs = RootArgs

export async function deployTestCertManager(
  client: ExtendedViemWalletClient,
  rootArgs: TestCertManagerRootArgs,
): Promise<EthAddress> {
  const { address } = await deployL1Contract(client, TestCertManagerAbi, TestCertManagerBytecode, [
    {
      certHash: rootArgs.certHash.toString() as Hex,
      notAfter: BigInt(rootArgs.notAfter),
      maxPathLen: BigInt(rootArgs.maxPathLen),
      subjectHash: rootArgs.subjectHash.toString() as Hex,
      pubKey: ("0x" + rootArgs.pubKey.toString("hex")) as Hex,
    },
  ])
  return address
}
