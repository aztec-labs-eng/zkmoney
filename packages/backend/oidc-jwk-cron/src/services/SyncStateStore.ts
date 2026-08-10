// Change-gate state for the JWK sync: one SSM parameter holding {issuer: fingerprint} for the
// last key sets written on-chain. Pure cache — lost or unreadable state just means one redundant
// (idempotent) on-chain write, so every failure path falls open to "write".

import { SSMClient, GetParameterCommand, PutParameterCommand } from "@aws-sdk/client-ssm"
import { createHash } from "node:crypto"

export type IssuerFingerprints = Record<string, string>

export function fingerprintJwkIds(jwkIds: bigint[]): string {
  return createHash("sha256")
    .update(
      jwkIds
        .map((id) => id.toString())
        .sort()
        .join(","),
    )
    .digest("hex")
}

export class SyncStateStore {
  private client: SSMClient
  private parameterName: string

  constructor(parameterName: string, region?: string) {
    this.parameterName = parameterName
    this.client = new SSMClient({ region: region ?? process.env.AWS_REGION ?? "us-east-1" })
  }

  /** Returns undefined when JWKS_STATE_PARAM is unset — gate off, every run writes. */
  static fromEnv(): SyncStateStore | undefined {
    const name = process.env.JWKS_STATE_PARAM
    return name ? new SyncStateStore(name) : undefined
  }

  public async load(): Promise<IssuerFingerprints> {
    try {
      const { Parameter } = await this.client.send(
        new GetParameterCommand({ Name: this.parameterName }),
      )
      return Parameter?.Value ? (JSON.parse(Parameter.Value) as IssuerFingerprints) : {}
    } catch (err) {
      if ((err as Error).name !== "ParameterNotFound") {
        console.warn("SyncStateStore: failed to load state, treating all issuers as changed:", err)
      }
      return {}
    }
  }

  public async save(fingerprints: IssuerFingerprints): Promise<void> {
    try {
      await this.client.send(
        new PutParameterCommand({
          Name: this.parameterName,
          Value: JSON.stringify(fingerprints),
          Type: "String",
          Overwrite: true,
        }),
      )
    } catch (err) {
      console.warn("SyncStateStore: failed to save state (next run will re-write on-chain):", err)
    }
  }
}
