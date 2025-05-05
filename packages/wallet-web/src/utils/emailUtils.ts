import { AztecAddress } from "@aztec/aztec.js";
import { EmailRegistryService, KernelAccountWalletWithKey } from "src/backend";


// Define a consistent interface for email lookup results
export interface EmailLookupResult {
  success: boolean;
  message: string;
  address?: string;
  isChecking: boolean;
}

/**
 * Lookup an email address in the registry
 * @param email The email to look up
 * @param emailRegistryService The email registry service instance
 * @param pxe The PXE instance for registering senders
 * @returns Promise resolving to the lookup result
 */
export async function lookupEmailAddress(
  email: string, 
  emailRegistryService: EmailRegistryService | null,
  pxe: any | null,
  kernelAccount: KernelAccountWalletWithKey | null
): Promise<EmailLookupResult> {
  if (!emailRegistryService || !pxe || !kernelAccount) {
    return {
      success: false,
      message: "Email registry service not available",
      isChecking: false
    };
  }
  
  try {
    const associatedAddress = await emailRegistryService.getRegisteredAddress(email, kernelAccount);
    
    if (associatedAddress) {
      // Register the address with PXE
      const aztecAddress = AztecAddress.fromString(associatedAddress);
      await pxe.registerSender(aztecAddress);
      
      return {
        success: true,
        message: `Address found for ${email}: ${associatedAddress.substring(0, 6)}...${associatedAddress.substring(associatedAddress.length - 4)}`,
        address: associatedAddress,
        isChecking: false
      };
    } else {
      return {
        success: false,
        message: "No registered address found for this email",
        isChecking: false
      };
    }
  } catch (err) {
    console.error("Failed to lookup email:", err);
    
    let errorMessage = "Failed to lookup email address";
    if (err instanceof Error) {
      errorMessage = err.message;
    }
    
    return {
      success: false,
      message: errorMessage,
      isChecking: false
    };
  }
}

// Regex to check if a string is an email
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;