import { DEFAULT_ENS_DOMAIN } from "./resolve"

/** Build-time configuration. Everything here is public: it ships in the bundle. */
export const env = {
  ensDomain: (import.meta.env.VITE_ENS_DOMAIN as string | undefined) || DEFAULT_ENS_DOMAIN,
  // The page resolves mainnet tags and moves mainnet funds wherever it is hosted, so its links open
  // the mainnet wallet too; only a local dev server points at staging.
  walletUrl:
    typeof location !== "undefined" && location.hostname === "localhost"
      ? "https://wallet.staging.zk.money"
      : "https://wallet.zk.money",
}
