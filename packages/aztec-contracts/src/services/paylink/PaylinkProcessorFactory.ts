import { BasePaylinkProcessor } from "./processors/BasePaylinkProcessor.js"
import { EmailPaylinkProcessor } from "./processors/EmailPaylinkProcessor.js"
import { NamePaylinkProcessor } from "./processors/NamePaylinkProcessor.js"
import { TwitterPaylinkProcessor } from "./processors/TwitterPaylinkProcessor.js"
import { PaylinkType } from "../PaylinkService.js"

/**
 * Factory for creating paylink processors based on type
 * Implements the Factory Pattern for clean separation of concerns
 */
export class PaylinkProcessorFactory {
  // Cache processors for reuse (they are stateless)
  private static processors: Map<PaylinkType, BasePaylinkProcessor> = new Map()

  /**
   * Create or retrieve a processor for the given paylink type
   * @param type - The paylink type
   * @returns The appropriate processor instance
   * @throws Error if the paylink type is not supported
   */
  static create(type: PaylinkType): BasePaylinkProcessor {
    // Return cached processor if exists
    const cached = this.processors.get(type)
    if (cached) {
      return cached
    }

    // Create new processor based on type
    let processor: BasePaylinkProcessor

    switch (type) {
      case "email":
        processor = new EmailPaylinkProcessor()
        break

      case "zkp_name":
        processor = new NamePaylinkProcessor()
        break

      case "twitter":
        processor = new TwitterPaylinkProcessor()
        break

      default:
        throw new Error(`Unsupported paylink type: ${type}`)
    }

    // Cache and return
    this.processors.set(type, processor)
    return processor
  }

  /**
   * Get all supported paylink types
   * @returns Array of supported paylink types
   */
  static getSupportedTypes(): PaylinkType[] {
    return ["email", "zkp_name", "twitter"]
  }

  /**
   * Check if a paylink type is supported
   * @param type - The paylink type to check
   * @returns True if supported, false otherwise
   */
  static isSupported(type: string): type is PaylinkType {
    return this.getSupportedTypes().includes(type as PaylinkType)
  }

  /**
   * Clear the processor cache
   * Useful for testing
   */
  static clearCache(): void {
    this.processors.clear()
  }
}
