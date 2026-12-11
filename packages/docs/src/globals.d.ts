/** Set by src/sitePlugin.ts: "mainnet" for the production build, "testnet" for every other build. */
declare const __ENCLAVE_NETWORK__: "mainnet" | "testnet"

/** Set by src/sitePlugin.ts: the config profile each network's wallet loads (src/enclaveDefines.ts). */
declare const __ENCLAVE_PROFILE_URLS__: { mainnet: string; testnet: string }

/** The search plugin's own lookup, which its search bar and search page call. It ships no types. */
declare module "@easyops-cn/docusaurus-search-local/dist/client/client/theme/searchByWorker" {
  export function searchByWorker(
    baseUrl: string,
    searchContext: string,
    input: string,
    limit: number,
  ): Promise<unknown[]>
}
