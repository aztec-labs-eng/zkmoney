/**
 * Centralized performance logging utility for PXE.
 * Set LOG_PERF to false to disable all performance logs.
 */

// 🎚️ MASTER TOGGLE - Set to false to disable ALL perf logs
export const LOG_PERF = false;

// Individual category toggles (useful for debugging specific areas)
export const LOG_CATEGORIES = {
  CACHE: true,
  ORACLE: true,
  KERNEL: true,
  SIMULATOR: true,
  RESET_BUILDER: true,
  STORAGE: true,
  CONTRACT_DATA: true,
  PRIVATE_EXECUTION: true,
  ALL: true, // Catches any logs without a category
};

/**
 * Performance logger - only logs if LOG_PERF is true
 */
export const perfLog = {
  /**
   * General performance log
   */
  log: (...args: any[]) => {
    if (LOG_PERF && LOG_CATEGORIES.ALL) {
      console.log(...args);
    }
  },

  /**
   * Cache-related logs
   */
  cache: (...args: any[]) => {
    if (LOG_PERF && LOG_CATEGORIES.CACHE) {
      console.log(...args);
    }
  },

  /**
   * Oracle callback logs
   */
  oracle: (...args: any[]) => {
    if (LOG_PERF && LOG_CATEGORIES.ORACLE) {
      console.log(...args);
    }
  },

  /**
   * Kernel execution logs
   */
  kernel: (...args: any[]) => {
    if (LOG_PERF && LOG_CATEGORIES.KERNEL) {
      console.log(...args);
    }
  },

  /**
   * Simulator logs
   */
  simulator: (...args: any[]) => {
    if (LOG_PERF && LOG_CATEGORIES.SIMULATOR) {
      console.log(...args);
    }
  },

  /**
   * Reset builder logs
   */
  resetBuilder: (...args: any[]) => {
    if (LOG_PERF && LOG_CATEGORIES.RESET_BUILDER) {
      console.log(...args);
    }
  },

  /**
   * Storage/DB logs
   */
  storage: (...args: any[]) => {
    if (LOG_PERF && LOG_CATEGORIES.STORAGE) {
      console.log(...args);
    }
  },

  /**
   * Contract data provider logs
   */
  contractData: (...args: any[]) => {
    if (LOG_PERF && LOG_CATEGORIES.CONTRACT_DATA) {
      console.log(...args);
    }
  },

  /**
   * Private execution logs
   */
  privateExecution: (...args: any[]) => {
    if (LOG_PERF && LOG_CATEGORIES.PRIVATE_EXECUTION) {
      console.log(...args);
    }
  },
};

/**
 * Convenience function for one-liner replacements
 */
export const plog = perfLog.log;
