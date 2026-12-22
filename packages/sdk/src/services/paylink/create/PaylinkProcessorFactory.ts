import { type ContractName, DEFAULT_CONTRACTS } from "../../../index.js"
import type { BasePaylinkProcessor } from "./processors/BasePaylinkProcessor.js"
import { DirectPaylinkProcessor } from "./processors/DirectPaylinkProcessor.js"
import { EmailPaylinkProcessor } from "./processors/EmailPaylinkProcessor.js"

export class PaylinkProcessorFactory {
  private static processors: Map<ContractName, BasePaylinkProcessor> = new Map()

  static create(type: ContractName): BasePaylinkProcessor {
    const cached = this.processors.get(type)
    if (cached) {
      return cached
    }

    let processor: BasePaylinkProcessor

    switch (type) {
      case DEFAULT_CONTRACTS.paylinkEmail:
        processor = new EmailPaylinkProcessor()
        break

      case DEFAULT_CONTRACTS.paylinkDirect:
        processor = new DirectPaylinkProcessor()
        break

      default:
        throw new Error(`Unsupported paylink type: ${type}`)
    }

    this.processors.set(type, processor)
    return processor
  }

  static getSupportedTypes(): ContractName[] {
    return [DEFAULT_CONTRACTS.paylinkEmail, DEFAULT_CONTRACTS.paylinkDirect]
  }

  static isSupported(type: ContractName): boolean {
    return this.getSupportedTypes().includes(type)
  }

  static clearCache(): void {
    this.processors.clear()
  }
}
