import { Fr } from "@aztec/aztec.js/fields"
import { createTxFromPublicCalls } from "../../utils/simulatePublic.js"
import { AUTH_TYPE } from "../../utils/types.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/stdlib/interfaces/client"
import { FunctionSelector, FunctionCall, FunctionType } from "@aztec/stdlib/abi"

export const getCurrentPubkeyIndex = async (
  address: AztecAddress,
  aztecNode: AztecNode,
  args: Fr[],
): Promise<boolean> => {
  const functionName = "get_current_pubkey_index"
  const selector = await FunctionSelector.fromSignature(functionName + "((Field))")
  const funcCall = new FunctionCall(
    functionName,
    address,
    selector,
    FunctionType.PUBLIC,
    false,
    true,
    args,
    [],
  )

  const info = await aztecNode.getNodeInfo()
  const blockHeader = (await aztecNode.getBlockHeader())!

  const tx = await createTxFromPublicCalls({ info, blockHeader }, [funcCall])
  const result = await aztecNode.simulatePublicCalls(tx, true)
  const returnValues = result.publicReturnValues.map((x) => x.values ?? [])

  if (!returnValues || !returnValues[0] || !returnValues[0][0]) {
    return false
  }

  return returnValues[0][0].isZero()
}

export const getSigOffset = (authType: AUTH_TYPE) => {
  if (authType === AUTH_TYPE.ECDSA_K256) {
    return 66
  } else if (authType === AUTH_TYPE.WEB_AUTHN) {
    return 360
  } else if (authType === AUTH_TYPE.DEV) {
    return 2
  }
  return 0
}
