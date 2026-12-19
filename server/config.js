import os from 'node:os';
import path from 'node:path';

export const APP_VERSION = '1.1.0';
export const PORT = Number(process.env.MYTHOS_PORT || 4747);
export const HOST = '127.0.0.1'; // loopback only: nothing is exposed to the network

/** Default data root: ~/Documents/Mythos (override with MYTHOS_DATA). */
export function defaultDataRoot() {
  return process.env.MYTHOS_DATA || path.join(os.homedir(), 'Documents', 'Mythos');
}
