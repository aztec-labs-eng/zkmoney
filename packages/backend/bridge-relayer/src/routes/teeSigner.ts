import { Router, type Request, type Response } from "express"
import {
  decodeRequest,
  encodeErrorResponse,
  encodeOkResponse,
  parseParams,
  type RpcMethod,
} from "@oxide/oxide-lib/codec.js"
import type {
  ExitFinalizationInput,
  FrozenMessageEscapeDoorFinalizationInput,
  FrozenNotesEscapeDoorFinalizationInput,
  TokenOperation,
} from "@oxide/oxide-lib/types.js"
import type { BridgeService } from "../BridgeService.js"
import type { ITEESigner } from "../tee/ITEESigner.js"

interface TeeSignerRouterDeps {
  bridgeService: BridgeService
}

export function createTeeSignerRouter({ bridgeService }: TeeSignerRouterDeps): Router {
  const router = Router()

  router.get("/status", (_req: Request, res: Response) => {
    const signer = bridgeService.getTeeSigner()
    res.json({
      service: "bridge-relayer-sandbox-tee-signer",
      network: "sandbox",
      publicKey: {
        x: buffer32ToHex(signer.publicKey.x),
        y: buffer32ToHex(signer.publicKey.y),
      },
      ethAddress: signer.ethAddress.toString(),
      encryptionPublicKey: buffer32ToHex(signer.encryptionPublicKey),
    })
  })

  router.post("/rpc", async (req: Request, res: Response) => {
    try {
      const decoded = await decodeRequest(JSON.stringify(req.body ?? null))
      if (decoded.kind !== "plaintext") {
        throw new Error("encrypted RPC is not supported by the sandbox tee signer endpoint")
      }
      const result = await dispatchSignerRpc(
        bridgeService.getTeeSigner(),
        decoded.method,
        decoded.params,
      )
      res.type("application/json").send(encodeOkResponse(result))
    } catch (err) {
      res.status(500).type("application/json").send(encodeErrorResponse(err))
    }
  })

  return router
}

async function dispatchSignerRpc(
  signer: ITEESigner,
  method: RpcMethod,
  rawParams: unknown,
): Promise<unknown> {
  switch (method) {
    case "getAttestation":
      throw new Error("getAttestation is not available for the sandbox local TEE signer")
    case "signTokenOperation":
      return await signer.signTokenOperation(
        (await parseParams(method, rawParams)) as TokenOperation,
      )
    case "signExitFinalization":
      return await signer.signExitFinalization(
        (await parseParams(method, rawParams)) as ExitFinalizationInput,
      )
    case "signFrozenNotesEscapeDoorFinalization":
      return await signer.signFrozenNotesEscapeDoorFinalization(
        (await parseParams(method, rawParams)) as FrozenNotesEscapeDoorFinalizationInput,
      )
    case "signFrozenMessageEscapeDoorFinalization":
      return await signer.signFrozenMessageEscapeDoorFinalization(
        (await parseParams(method, rawParams)) as FrozenMessageEscapeDoorFinalizationInput,
      )
  }
}

function buffer32ToHex(value: { toBuffer(): Buffer }): `0x${string}` {
  return `0x${value.toBuffer().toString("hex")}`
}
