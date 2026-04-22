import { ALLOWED_PAYLINK_DOMAINS, AZTEC_ADDRESS_LENGTH, EXPECTED_ESCROW_CLASS_ID, EXPECTED_TOKEN_CLASS_ID, MAX_EMAIL_LENGTH, MAX_PAYLINK_LENGTH, MAX_TX_HASH_LENGTH, RATE_LIMIT_MAX_REQUESTS, RATE_LIMIT_WINDOW, } from "./constants";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
// Rate limiting store (in production, use Redis or similar)
//TODO: Investigate whether this is the best option
export const rateLimitStore = new Map();
// Export for testing purposes
export const clearRateLimitStore = () => {
    rateLimitStore.clear();
};
export const checkRateLimit = (ip) => {
    const now = Date.now();
    const clientData = rateLimitStore.get(ip);
    if (!clientData || now > clientData.resetTime) {
        // Reset or initialize
        rateLimitStore.set(ip, {
            count: 1,
            resetTime: now + RATE_LIMIT_WINDOW,
        });
        return true;
    }
    if (clientData.count >= RATE_LIMIT_MAX_REQUESTS) {
        return false;
    }
    clientData.count++;
    return true;
};
// Clean up expired rate limit entries periodically
setInterval(() => {
    const now = Date.now();
    for (const [ip, data] of rateLimitStore.entries()) {
        if (now > data.resetTime) {
            rateLimitStore.delete(ip);
        }
    }
}, RATE_LIMIT_WINDOW);
export const isValidEmail = (email) => {
    if (!email || typeof email !== "string" || email.length > MAX_EMAIL_LENGTH) {
        return false;
    }
    // Basic email regex - more comprehensive than simple checks
    const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
    // Check for email injection attempts
    if (email.includes("\n") || email.includes("\r") || email.includes("\0")) {
        return false;
    }
    return emailRegex.test(email);
};
export const isValidTxHash = (txHash) => {
    if (!txHash || typeof txHash !== "string") {
        return false;
    }
    // Check length and format
    if (txHash.length !== MAX_TX_HASH_LENGTH || !txHash.startsWith("0x")) {
        return false;
    }
    // Check if remaining characters are valid hex
    const hexPart = txHash.slice(2);
    return /^[a-fA-F0-9]+$/.test(hexPart);
};
export const isValidAztecAddress = (address) => {
    if (!address || typeof address !== "string") {
        return false;
    }
    // Check length and format for Aztec addresses
    if (address.length !== AZTEC_ADDRESS_LENGTH || !address.startsWith("0x")) {
        return false;
    }
    // Check if remaining characters are valid hex
    const hexPart = address.slice(2);
    return /^[a-fA-F0-9]+$/.test(hexPart);
};
export const isValidPaylink = (paylink) => {
    if (!paylink || typeof paylink !== "string" || paylink.length > MAX_PAYLINK_LENGTH) {
        return false;
    }
    try {
        const url = new URL(paylink);
        // Check protocol
        if (!["http:", "https:"].includes(url.protocol)) {
            return false;
        }
        // Check domain whitelist
        const hostname = url.hostname.toLowerCase();
        const isAllowedDomain = ALLOWED_PAYLINK_DOMAINS.some((domain) => {
            // For localhost and 127.0.0.1, allow any port in development
            if ((domain === "localhost" || domain === "127.0.0.1") &&
                (hostname === "localhost" || hostname === "127.0.0.1")) {
                return true;
            }
            // For other domains, exact match or subdomain match
            return hostname === domain || hostname.endsWith("." + domain);
        });
        if (!isAllowedDomain) {
            return false;
        }
        return true;
    }
    catch {
        return false;
    }
};
export const sanitizeEmail = (email) => {
    // Remove any potential injection characters
    return email.replace(/[\r\n\0]/g, "").trim();
};
// Validate that an address corresponds to a deployed contract
export const validateContractExists = async (aztecNode, address, contractType) => {
    try {
        if (!isValidAztecAddress(address)) {
            return { isValid: false, error: `Invalid ${contractType} address format` };
        }
        const aztecAddress = AztecAddress.fromString(address);
        const contractInstance = await aztecNode.getContract(aztecAddress);
        if (!contractInstance) {
            return { isValid: false, error: `${contractType} contract not found` };
        }
        // skip this in development as class ids could be different from the production ones
        if (process.env.NODE_ENV === "production") {
            if (contractType === "Escrow") {
                if (contractInstance.currentContractClassId?.toString() !== EXPECTED_ESCROW_CLASS_ID) {
                    return { isValid: false, error: "Escrow contract has invalid class ID" };
                }
            }
            else if (contractType === "Token") {
                if (contractInstance.currentContractClassId?.toString() !== EXPECTED_TOKEN_CLASS_ID) {
                    return { isValid: false, error: "Token contract has invalid class ID" };
                }
            }
        }
        // Additional validation: check if contract has a valid class ID
        if (!contractInstance.currentContractClassId) {
            return { isValid: false, error: `${contractType} contract has no class ID` };
        }
        return { isValid: true };
    }
    catch (error) {
        console.error(`Error validating ${contractType} contract:`, error);
        return { isValid: false, error: `Failed to validate ${contractType} contract` };
    }
};
//# sourceMappingURL=mailHelper.js.map