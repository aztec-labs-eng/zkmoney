/**
 * Pure builders for the sandbox `.env.*` files the deploy script writes. Split from
 * deploySandboxOxide.ts so their unit test does not import the deploy path's Aztec/artifact
 * dependency tree.
 */

export function envFile(entries: Record<string, string | undefined>): string {
  return (
    Object.entries(entries)
      .filter((entry): entry is [string, string] => Boolean(entry[1]))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") + "\n"
  )
}

/**
 * account-service boots from the profile the local config-service host serves: the CONFIG_* triple
 * is its whole address source (chain id, registry, factory, ensDomain come from the document plus
 * the manifest it points at). What stays env is what a public document cannot carry — keys and the
 * self-mode paymaster — plus the L1 RPC override. config-service serves the base band only;
 * offset-band runs override CONFIG_PROFILE_URL explicitly, like the relayer's manifest URL.
 */
export function accountServiceSandboxEnv(values: {
  port: string
  configServiceBaseUrl: string
  l1RpcUrl: string
  paymaster: string
  domainOwnerPrivateKey: string
  paymasterSignerPrivateKey: string
  bundlerPrivateKey: string
}): Record<string, string> {
  return {
    ENABLED_SERVICES: "domain,paymaster,bundler",
    IS_TEST_MODE: "true",
    PORT: values.port,
    CONFIG_PROFILE_URL: `${values.configServiceBaseUrl}/profiles/sandbox.json`,
    CONFIG_EXPECTED_PROFILE_ID: "sandbox",
    NETWORK: "sandbox",
    OXIDE_ACCOUNT_L1_RPC_URL: values.l1RpcUrl,
    OXIDE_ACCOUNT_PAYMASTER: values.paymaster,
    OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY: values.domainOwnerPrivateKey,
    OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY: values.paymasterSignerPrivateKey,
    OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY: values.bundlerPrivateKey,
  }
}
