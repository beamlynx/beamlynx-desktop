// The person's Anthropic API key, for the app's own agent (built-in-agent.ts).
//
// It stays in the main process. The window can save it, remove it, and ask
// whether one is set, but it never reads it back. It is encrypted with the OS
// keychain (safeStorage), as saved database passwords are
// (credential-store.ts). Where the keychain can't protect it, it is kept in
// memory until the app quits, and never written.
import { app, safeStorage } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { getCredentialsStatus } from '../credential-store';

const FILE = 'anthropic-key.json';

let inMemory: string | null = null;

const filePath = () => path.join(app.getPath('userData'), FILE);

export type ApiKeyStatus = { set: boolean; saved: boolean };

export function getApiKey(): string | null {
  if (inMemory) return inMemory;
  try {
    const { encrypted } = JSON.parse(fs.readFileSync(filePath(), 'utf-8'));
    if (typeof encrypted !== 'string') return null;
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
  } catch {
    return null;
  }
}

export function getApiKeyStatus(): ApiKeyStatus {
  return { set: getApiKey() !== null, saved: inMemory === null && fs.existsSync(filePath()) };
}

export function setApiKey(key: string): ApiKeyStatus {
  const trimmed = key.trim();
  if (!trimmed) return getApiKeyStatus();
  if (!getCredentialsStatus().persistenceAvailable) {
    inMemory = trimmed;
    return { set: true, saved: false };
  }
  inMemory = null;
  const encrypted = safeStorage.encryptString(trimmed).toString('base64');
  const tmp = `${filePath()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ encrypted }), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmp, filePath());
  return { set: true, saved: true };
}

export function clearApiKey(): ApiKeyStatus {
  inMemory = null;
  fs.rmSync(filePath(), { force: true });
  return { set: false, saved: false };
}
