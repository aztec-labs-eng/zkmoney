import { getAddress } from "viem"

/** A deployment's `MultiStepExecutor`, with every adapter a payout or a bridge-out calls. */
export const EXECUTOR = {
  id: "fea-multistep-v6",
  address: getAddress(`0x${"e0".repeat(20)}`),
  adapters: {
    makerPsm: getAddress(`0x${"a1".repeat(20)}`),
    curve: getAddress(`0x${"a2".repeat(20)}`),
    across: getAddress(`0x${"a3".repeat(20)}`),
    uniswapV3: getAddress(`0x${"a4".repeat(20)}`),
    weth: getAddress(`0x${"a5".repeat(20)}`),
  },
  recoveryEscrowFactory: getAddress(`0x${"ef".repeat(20)}`),
}

/** What a tuple names for the executor to pay a withdrawal: the token, its bridge and the fee jar. */
export const EXECUTOR_TUPLE = {
  token: `0x${"da".repeat(20)}`,
  bridgeKey: "dai",
  feeJar: `0x${"6a".repeat(20)}`,
}
