import { AztecAddress } from "@aztec/aztec.js"
import { getDefaultPXEURL } from "./constants"

type DeployedContractAddresses = {
  webauthnModule: string
  tokens: {
    ETH: string
    DAI: string
    USDC: string
  }
  fpcContract: string
  emailRegistry: string
}

export class AddressGetter {
  private isProd: boolean
  constructor() {
    const pxeURL = localStorage.getItem("obsidion_pxe_url") || getDefaultPXEURL()
    console.log("[AddressGetter] pxeURL: ", pxeURL)

    if (pxeURL === "https://pxe.obsidion.xyz") {
      this.isProd = true
    }

    this.isProd = false
  }

  getIsProd() {
    return this.isProd
  }

  private hardcodedProdAddresses: DeployedContractAddresses = {
    webauthnModule: "0x0a01ff6e79b8c6b3a878ce5186bb852e6bd60d4a5711f297972ff1291c630bb9",
    tokens: {
      ETH: "0x1cfea6e75cbed882324f58382668d2592bcd51ad7a88cbb31be54ef80492e255",
      DAI: "0x245eebb3bc50a6010b4b3783f3efb9534ec6216e269976cf5d1cccdf2ec6f700",
      USDC: "0x29facc29f721cd0170372a0c7ac2cfd3b6355ab4dd3e87263f76c9bd4d26a483",
    },
    fpcContract: "0x0a7cd9a4277f61928e45ffeec3cd0c42981d62dfc2f707558af4130cd7a4e42d",
    emailRegistry: "0x0ba7698f1b856be6075d8736a2f19eeebcaba624075c9a48eb69b91bea0825b4",
  }

  // TODO: return type of tokens from localstorage and remove hardcodedProdAddresses are different
  getTokenAddresses() {
    if (this.isProd) {
      const deployedAddresses = this.hardcodedProdAddresses.tokens
      return deployedAddresses ? deployedAddresses : undefined
    } else {
      const storedTokenAddresses = localStorage.getItem("tokens")
      return storedTokenAddresses ? storedTokenAddresses : undefined
    }
  }

  getWebAuthnModuleAddress(): AztecAddress | undefined {
    if (this.isProd) {
      const deployedAddresses = this.hardcodedProdAddresses.webauthnModule
      return deployedAddresses ? AztecAddress.fromString(deployedAddresses) : undefined
    } else {
      const storedWebAuthnModule = localStorage.getItem("webauthn_module")
      return storedWebAuthnModule ? AztecAddress.fromString(storedWebAuthnModule) : undefined
    }
  }

  getFpcAddress(): AztecAddress | undefined {
    if (this.isProd) {
      const deployedAddresses = this.hardcodedProdAddresses.fpcContract
      return deployedAddresses ? AztecAddress.fromString(deployedAddresses) : undefined
    } else {
      const storedFpcAddress = localStorage.getItem("fpcAddress")
      return storedFpcAddress ? AztecAddress.fromString(storedFpcAddress) : undefined
    }
  }

  getEmailRegistryAddress(): AztecAddress | undefined {
    if (this.isProd) {
      const deployedAddresses = this.hardcodedProdAddresses.emailRegistry
      return deployedAddresses ? AztecAddress.fromString(deployedAddresses) : undefined
    } else {
      const storedEmailRegistry = localStorage.getItem("email_registry")
      return storedEmailRegistry ? AztecAddress.fromString(storedEmailRegistry) : undefined
    }
  }
}
