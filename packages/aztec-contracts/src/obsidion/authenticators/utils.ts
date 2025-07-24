import {
  AztecAddress,
  AztecNode,
  FunctionCall,
  FunctionSelector,
  FunctionType,
} from "@aztec/aztec.js"
import { Fr } from "@aztec/foundation/fields"
import { createTxFromPublicCalls } from "../../utils/simulatePublic.js"
import { AUTH_TYPE } from "../../utils/types.js"

export const getCurrentPubkeyIndex = async (
  address: AztecAddress,
  aztecNode: AztecNode,
  args: Fr[],
): Promise<boolean> => {
  console.log("address: ", address.toString())
  console.log(
    "args: ",
    args.map((a) => a.toString()),
  )
  const functionName = "get_current_pubkey_index"
  const selector = await FunctionSelector.fromSignature(functionName + "((Field))")
  console.log("selector: ", selector.toString())
  const funcCall = new FunctionCall(
    functionName,
    address,
    selector,
    FunctionType.PUBLIC,
    true,
    args,
    [],
  )

  const info = await aztecNode.getNodeInfo()
  const blockHeader = (await aztecNode.getBlockHeader())!

  const tx = await createTxFromPublicCalls({ info, blockHeader }, [funcCall])
  const result = await aztecNode.simulatePublicCalls(tx, true)
  const returnValues = result.publicReturnValues.map((x) => x.values ?? [])

  console.log("returnValues: ", returnValues)

  if (!returnValues || !returnValues[0] || !returnValues[0][0]) {
    return false
  }

  console.log("returnValues[0][0]: ", returnValues[0][0])
  console.log("returnValues[0][0] str: ", returnValues[0][0].toString())
  console.log("returnValues[0][0] map: ", returnValues[0][0].toString())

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
