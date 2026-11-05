/**
 * The `MultiStepExecutor` and the adapters its routes step through, shared by every route of the sandbox deployment.
 * The Sky converter adapter converts through the Sky bring-up's DaiUsds. On a mainnet fork it also deploys the
 * Maker PSM adapter (a route's step names the PSM), the Uniswap v3 adapter over mainnet's router and the
 * WETH adapter over mainnet's WETH.
 */
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import {
  ERC4626AdapterAbi,
  ERC4626AdapterBytecode,
  MakerPsmAdapterAbi,
  MakerPsmAdapterBytecode,
  MultiStepExecutorAbi,
  MultiStepExecutorBytecode,
  PortalDepositAdapterAbi,
  PortalDepositAdapterBytecode,
  SkyConverterAdapterAbi,
  SkyConverterAdapterBytecode,
  UniswapV3AdapterAbi,
  UniswapV3AdapterBytecode,
  WethAdapterAbi,
  WethAdapterBytecode,
} from "@oxide/l1-contracts/artifacts.js"
import type { Abi, Address, Hex } from "viem"

export interface MultiStepContracts {
  multiStepExecutor: Address
  erc4626Adapter: Address
  portalDepositAdapter: Address
  skyConverterAdapter: Address
  makerPsmAdapter?: Address
  uniswapV3Adapter?: Address
  wethAdapter?: Address
}

export async function deployMultiStep(params: {
  client: ExtendedViemWalletClient
  daiUsds: Address
  /** Mainnet's Uniswap UniversalRouter and WETH; set on a fork only. */
  mainnet?: { uniswapRouter: Address; weth: Address }
}): Promise<MultiStepContracts> {
  const deploy = async (abi: Abi, bytecode: Hex, args: readonly unknown[] = []): Promise<Address> =>
    (await deployL1Contract(params.client, abi, bytecode, args)).address.toString() as Address

  console.log("Deploying the MultiStepExecutor and its adapters...")
  return {
    multiStepExecutor: await deploy(MultiStepExecutorAbi, MultiStepExecutorBytecode),
    erc4626Adapter: await deploy(ERC4626AdapterAbi, ERC4626AdapterBytecode),
    portalDepositAdapter: await deploy(PortalDepositAdapterAbi, PortalDepositAdapterBytecode),
    skyConverterAdapter: await deploy(SkyConverterAdapterAbi, SkyConverterAdapterBytecode, [
      params.daiUsds,
    ]),
    ...(params.mainnet && {
      makerPsmAdapter: await deploy(MakerPsmAdapterAbi, MakerPsmAdapterBytecode),
      uniswapV3Adapter: await deploy(UniswapV3AdapterAbi, UniswapV3AdapterBytecode, [
        params.mainnet.uniswapRouter,
      ]),
      wethAdapter: await deploy(WethAdapterAbi, WethAdapterBytecode, [params.mainnet.weth]),
    }),
  }
}
