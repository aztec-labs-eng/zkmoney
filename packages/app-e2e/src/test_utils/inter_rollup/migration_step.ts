import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';

export interface MigrationContext {
  source: string;
  scenario?: string;
  logDir: string;
}

export class MigrationStepError extends Error {
  constructor(context: MigrationContext, step: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `Migration from source ${context.source}, scenario ${context.scenario ?? '(shared setup)'}, ` +
        `failed at step "${step}": ${reason}\nLogs of every process: ${context.logDir}`,
      { cause },
    );
    this.name = 'MigrationStepError';
  }
}

export const migrationLogger = getLogger();

export async function step<T>(context: MigrationContext, name: string, fn: () => Promise<T>): Promise<T> {
  const where = context.scenario ? `${context.source}/${context.scenario}` : context.source;
  migrationLogger.info(`[migration ${where}] ${name}`);
  try {
    return await fn();
  } catch (err) {
    if (err instanceof MigrationStepError) {
      throw err;
    }
    throw new MigrationStepError(context, name, err);
  }
}
