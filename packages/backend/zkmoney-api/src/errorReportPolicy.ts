/**
 * Error-report read policy. Migration 011's view and src/db/cloud-console-read-contract.v1.json state
 * the same values; test/cloudConsoleReadContract.test.ts keeps them in step.
 */

/** Days a report stays visible through `cloud_console_error_reports`. Deletion is a separate step. */
export const ERROR_REPORT_RETENTION_DAYS = 90

/** Version of the error-report read contract that consoles consume. */
export const CLOUD_CONSOLE_READ_CONTRACT_VERSION = 1
