import { requireValue, stringField } from './commands.js';
import { environmentName, sharedSeeds } from './environment.js';

export function seedName(environment: unknown, id: string): string {
  if (!sharedSeeds(stringField(environment, 'environment', environmentName))) return id;
  const label = id.lastIndexOf('-');
  requireValue(label > 0, `unit ID ${id} has no label; with sharedSeeds an ID is <seed name>-<label>`);
  return id.slice(0, label);
}
