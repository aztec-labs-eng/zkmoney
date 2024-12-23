import { PXE, SignerlessWallet } from "@aztec/aztec.js"
import { AztecWalletRPC } from "../aztec-rpc/wallet.js"
import { JSONRPCResponse } from "./types.js"
import { JSONRPCParams } from "./types.js"
import { AztecWalletRPCMethodMap } from "../aztec-rpc/types.js"
import { JSONRPCRequest } from "./types.js"
import { JSONRPCServer } from "./server.js"

const incompatibleSendResponse = async (
  context: string, // Incorrect type: should be AztecWalletContext
  request: JSONRPCRequest<AztecWalletRPCMethodMap, keyof AztecWalletRPCMethodMap, JSONRPCParams>,
  response: JSONRPCResponse<AztecWalletRPCMethodMap, keyof AztecWalletRPCMethodMap>,
) => Promise<void>

// Instantiating AztecWalletRPC with the incompatible sendResponse
// const aztecWalletRPC = new JSONRPCServer(incompatibleSendResponse)

// const incompatibleSendResponse = async (
//   context: any, // Incorrect type: should be AztecWalletContext
//   request: any, // Incorrect type: should be JSONRPCRequest<AztecWalletRPCMethodMap, keyof AztecWalletRPCMethodMap, JSONRPCParams>
//   response: any, // Incorrect type: should be JSONRPCResponse<AztecWalletRPCMethodMap, keyof AztecWalletRPCMethodMap>
// ): Promise<void> => {
//   console.log("Incompatible sendResponse called")
//   // Attempting to handle the response incorrectly
// }

// const aztecWalletRPC = new AztecWalletRPC(new SignerlessWallet({} as PXE), incompatibleSendResponse)

// console.log("aztecWalletRPC: ", aztecWalletRPC)
