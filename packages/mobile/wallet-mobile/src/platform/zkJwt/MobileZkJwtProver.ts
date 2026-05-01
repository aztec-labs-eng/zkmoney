import type { IZkJwtProver, ZkJwtProofResult } from "@obsidion/front-core"
import type { JwtInput } from "@obsidion/sdk"

import { proveFromJwt } from "./ZkJwtProver"

export class MobileZkJwtProver implements IZkJwtProver {
  async prove(jwtInput: JwtInput, caller: string): Promise<ZkJwtProofResult> {
    return proveFromJwt(jwtInput, caller)
  }
}
