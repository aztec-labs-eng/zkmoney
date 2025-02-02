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
    webauthnModule: "0x213713af899daedef1cc5ca30050c1b163e6b72098cbbbfe70a9958646f95f5a",
    tokens: {
      ETH: "0x2a22e1148e53b77d16c83b890a5f5b6ac8009cf8bff0b74b10393f7c3f0e10fa",
      DAI: "0x00f5c32caebd2ac61459021659f0422bba8406cb2971b5d3c57ea70d371c7354",
      USDC: "0x10c3b8dc16e9a31c1cf3d90eb50f8a2ce535c20fa75e03199a515f43bfe0a897",
    },
    fpcContract: "0x0ba7698f1b856be6075d8736a2f19eeebcaba624075c9a48eb69b91bea0825b4",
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
