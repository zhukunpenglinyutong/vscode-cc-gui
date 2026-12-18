import { createCipheriv, createDecipheriv, pbkdf2, randomBytes } from 'crypto';
import { promisify, TextDecoder } from 'util';
import { isRecord } from './codemossJsonStore.ts';
import type { ProviderKind } from './providerChanges.ts';

export const backupLimit = 8 * 1024 * 1024;
const format = 'ccgui-provider-backup';
const iterations = 600_000;
const derive = promisify(pbkdf2);

type Failure = 'tooLarge' | 'invalidFile' | 'wrongPassword' | 'wrongEngine' | 'passwordRequired'
  | 'passwordShort' | 'passwordMismatch' | 'cancelled' | 'empty' | 'changed' | 'busy' | 'exists' | 'liveDatabase';
export class BackupError extends Error {
  constructor(code: Failure = 'invalidFile') { super(code); }
}

export function boundedTree(value: unknown, depth = 0): void {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new BackupError();
  if (!value || typeof value !== 'object') return;
  if (depth >= 64) throw new BackupError();
  for (const child of Object.values(value)) boundedTree(child, depth + 1);
}

export function backupObject(text: string) {
  if (Buffer.byteLength(text) > backupLimit) throw new BackupError('tooLarge');
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new BackupError(); }
  if (!isRecord(value)) throw new BackupError();
  boundedTree(value);
  return value;
}

function checkPassword(password: string) {
  if (password.length > 1024) throw new BackupError();
}

function parseBytes(bytes: Buffer) {
  if (bytes.length > backupLimit) throw new BackupError('tooLarge');
  return backupObject(new TextDecoder('utf8', { fatal: true }).decode(bytes));
}

function binary(value: unknown) {
  if (typeof value !== 'string') throw new BackupError();
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new BackupError();
  return bytes;
}

// v0.7 ProviderBackupCodec authenticates the engine and appends the 16-byte tag.
async function encrypt(engine: ProviderKind, payload: object, password: string) {
  const salt = randomBytes(16), iv = randomBytes(12);
  const key = await derive(password, salt, iterations, 32, 'sha256');
  const plaintext = Buffer.from(JSON.stringify(payload));
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(format + ':1:' + engine));
    const bytes = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    return { cipher: 'AES-256-GCM', kdf: 'PBKDF2-HMAC-SHA256', iterations,
      salt: salt.toString('base64'), iv: iv.toString('base64'), ciphertext: bytes.toString('base64') };
  } finally {
    plaintext.fill(0);
    key.fill(0);
  }
}

export async function encodeBackup(engine: ProviderKind, payload: Record<string, unknown>, password: string) {
  checkPassword(password);
  if (password && password.length < 8) throw new BackupError('passwordShort');
  boundedTree(payload, password ? 0 : 1);
  const data = password ? await encrypt(engine, payload, password) : { payload };
  const text = JSON.stringify({ format, version: 1, engine, encrypted: !!password, ...data });
  if (Buffer.byteLength(text) > backupLimit) throw new BackupError('tooLarge');
  return text;
}

export async function decodeBackup(engine: ProviderKind, bytes: Buffer, prompt: () => Promise<string>) {
  const doc = parseBytes(bytes);
  if (doc.format !== format || doc.version !== 1 || typeof doc.encrypted !== 'boolean') throw new BackupError();
  if (doc.engine !== engine) throw new BackupError('wrongEngine');
  if (!doc.encrypted) {
    if (!isRecord(doc.payload)) throw new BackupError();
    return doc.payload;
  }
  if (doc.cipher !== 'AES-256-GCM' || doc.kdf !== 'PBKDF2-HMAC-SHA256' || doc.iterations !== iterations) {
    throw new BackupError();
  }
  const salt = binary(doc.salt), iv = binary(doc.iv), data = binary(doc.ciphertext);
  if (salt.length !== 16 || iv.length !== 12 || data.length < 16) throw new BackupError();
  const password = await prompt();
  if (!password) throw new BackupError('passwordRequired');
  checkPassword(password);
  const key = await derive(password, salt, iterations, 32, 'sha256');
  const cipher = createDecipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(format + ':1:' + engine));
  cipher.setAuthTag(data.subarray(-16));
  const text = cipher.update(data.subarray(0, -16));
  try {
    try { cipher.final(); } catch { throw new BackupError('wrongPassword'); }
    return parseBytes(text);
  } finally {
    text.fill(0);
    key.fill(0);
  }
}
