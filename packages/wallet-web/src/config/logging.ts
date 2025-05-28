// Simple logging configuration
export const LOGGING_CONFIG = {
  // Enable verbose logging in development mode
  isVerbose: import.meta.env.DEV,
  
  // You can also manually override this if needed
  logLevel: import.meta.env.DEV ? 'verbose' : 'info',
} as const

// Utility function to check if verbose logging is enabled
export const isVerboseLoggingEnabled = () => LOGGING_CONFIG.isVerbose 