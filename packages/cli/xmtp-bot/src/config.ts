import { z } from "zod"

export const XMTP_ENVS = ["dev", "production", "local"] as const
export type XmtpEnv = (typeof XMTP_ENVS)[number]

export interface ResolvedConfig {
  ensGatewayUrl: string
  xmtpRegistryUrl: string
  addressRegistryUrl: string
  aztecNodeUrl: string
  xmtpEnv: XmtpEnv
  rollupId: string
  network: string
  home: string
}

export interface ConfigOverrides {
  ensGatewayUrl?: string
  xmtpRegistryUrl?: string
  addressRegistryUrl?: string
  aztecNodeUrl?: string
  xmtpEnv?: string
  rollupId?: string
  network?: string
  home?: string
}

const DEFAULTS: ResolvedConfig = {
  ensGatewayUrl: "http://localhost:5030",
  xmtpRegistryUrl: "http://localhost:5060",
  addressRegistryUrl: "http://localhost:8082",
  aztecNodeUrl: "http://localhost:8080",
  xmtpEnv: "dev",
  rollupId: "aztec-sandbox",
  network: "sandbox",
  home: defaultHome(),
}

function defaultHome(): string {
  const envHome = process.env.XMTP_BOT_HOME
  if (envHome && envHome.length > 0) return envHome
  const userHome = process.env.HOME ?? process.env.USERPROFILE
  if (!userHome) throw new Error("Cannot determine home directory: HOME is not set")
  return `${userHome}/.obsidion-cli`
}

const xmtpEnvSchema = z.enum(XMTP_ENVS)

export function resolveConfig(overrides: ConfigOverrides = {}): ResolvedConfig {
  const envFromVar = process.env.XMTP_BOT_ENV
  const envCandidate = overrides.xmtpEnv ?? envFromVar ?? DEFAULTS.xmtpEnv
  const parsedEnv = xmtpEnvSchema.safeParse(envCandidate)
  if (!parsedEnv.success) {
    throw new Error(
      `Invalid XMTP env "${envCandidate}". Expected one of: ${XMTP_ENVS.join(", ")}`,
    )
  }

  return {
    ensGatewayUrl:
      overrides.ensGatewayUrl ?? process.env.ENS_GATEWAY_URL ?? DEFAULTS.ensGatewayUrl,
    xmtpRegistryUrl:
      overrides.xmtpRegistryUrl ?? process.env.XMTP_REGISTRY_URL ?? DEFAULTS.xmtpRegistryUrl,
    addressRegistryUrl:
      overrides.addressRegistryUrl ??
      process.env.ADDRESS_REGISTRY_URL ??
      DEFAULTS.addressRegistryUrl,
    aztecNodeUrl:
      overrides.aztecNodeUrl ?? process.env.AZTEC_NODE_URL ?? DEFAULTS.aztecNodeUrl,
    xmtpEnv: parsedEnv.data,
    rollupId: overrides.rollupId ?? process.env.ROLLUP_ID ?? DEFAULTS.rollupId,
    network: overrides.network ?? process.env.NETWORK ?? DEFAULTS.network,
    home: overrides.home ?? DEFAULTS.home,
  }
}
