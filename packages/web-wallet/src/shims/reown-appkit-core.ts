// @walletconnect/ethereum-provider lazy-imports { createAppKit } only when
// showQrModal is true; we always pass false and render our own QR, so this shim
// keeps the multi-MB dead modal chunk (appkit + lit + a second viem) out of the bundle.
export function createAppKit(): never {
  throw new Error("WalletConnect QR modal is disabled")
}
