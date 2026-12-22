import { unitSalt } from '../lib/unit_salt.js';

export function broadcasterSalt(environment: string, channelId: string): string {
  return unitSalt('broadcaster', environment, 'channel', channelId);
}
