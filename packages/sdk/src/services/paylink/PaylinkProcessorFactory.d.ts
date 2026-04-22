import { ContractName } from "../../index.js";
import { BasePaylinkProcessor } from "./processors/BasePaylinkProcessor.js";
/**
 * Factory for creating paylink processors based on type
 * Implements the Factory Pattern for clean separation of concerns
 */
export declare class PaylinkProcessorFactory {
    private static processors;
    /**
     * Create or retrieve a processor for the given paylink type
     * @param type - The paylink type
     * @returns The appropriate processor instance
     * @throws Error if the paylink type is not supported
     */
    static create(type: ContractName): BasePaylinkProcessor;
    /**
     * Get all supported paylink types
     * @returns Array of supported paylink types
     */
    static getSupportedTypes(): ContractName[];
    /**
     * Check if a paylink type is supported
     * @param type - The paylink type to check
     * @returns True if supported, false otherwise
     */
    static isSupported(type: ContractName): boolean;
    /**
     * Clear the processor cache
     * Useful for testing
     */
    static clearCache(): void;
}
//# sourceMappingURL=PaylinkProcessorFactory.d.ts.map