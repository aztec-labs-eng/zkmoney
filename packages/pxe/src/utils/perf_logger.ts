/**
 * Centralized performance logging utility for PXE.
 * Minimal logging - only [Perf][ProveTx] logs are enabled.
 */

// Master toggle - Set to true to enable performance logs
export const LOG_PERF = true;

/**
 * Performance logger - only logs if LOG_PERF is true
 */
export const perfLog = {
  /**
   * General performance log (disabled)
   */
  log: (..._args: unknown[]) => {
    // Disabled
  },

  /**
   * Cache-related logs (disabled)
   */
  cache: (..._args: unknown[]) => {
    // Disabled
  },

  /**
   * Oracle callback logs (disabled)
   */
  oracle: (..._args: unknown[]) => {
    // Disabled
  },

  /**
   * ProveTx logs - THE ONLY ENABLED LOG
   */
  proveTx: (...args: unknown[]) => {
    if (LOG_PERF) {
      console.log('[Perf][ProveTx]', ...args);
    }
  },
};
