/**
 * Centralized performance logging utility for PXE.
 * Minimal logging - only [Perf][ProveTx] logs are enabled.
 */

export const LOG_PERF = true;

export const perfLog = {
  log: (..._args: unknown[]) => {
    // Disabled
  },

  cache: (..._args: unknown[]) => {
    // Disabled
  },

  oracle: (..._args: unknown[]) => {
    // Disabled
  },

  proveTx: (...args: unknown[]) => {
    if (LOG_PERF) {
      console.log('[Perf][ProveTx]', ...args);
    }
  },
};
