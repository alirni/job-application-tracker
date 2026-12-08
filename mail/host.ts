import { lstat, mkdir, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { classifyMail, MAIL_BATCH } from '../src/mail.ts';
import { eligibleMailMetadata } from './screen.ts';

const queueDirectory = join(homedir(), 'Library', 'Application Support', 'Job Application Tracker', 'inbox');
const filenamePattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/i;
const maxMessage = 8 * 1024;
const maxEnvelope = 256 * 1024;

type Request = { type: 'ping' } | { type: 'read' } | { type: 'ack'; filenames: string[] };
type Entry = { filename: string; delivery: Awaited<ReturnType<typeof classifyMail>> | null };

async function readQueue(directory: string) {
  const names = (await readdir(directory)).filter(name => filenamePattern.test(name));
  const files = (await Promise.all(names.map(async name => {
    const info = await lstat(join(directory, name)).catch(() => undefined);
    return { name, info };
  }))).filter(file => file.info?.isFile()).sort((a, b) => a.info!.mtimeMs - b.info!.mtimeMs);
  const entries: Entry[] = [];
  let unreadable = 0;
  for (const { name, info } of files.slice(0, MAIL_BATCH)) {
    try {
      if (info!.size > maxEnvelope) throw new Error('Envelope too large');
      const raw = JSON.parse(await readFile(join(directory, name), 'utf8')) as unknown;
      if (!raw || typeof raw !== 'object' || !('body' in raw) || !('messageId' in raw) || !('receivedAt' in raw)) {
        throw new Error('Invalid envelope');
      }
      const envelope = raw as Record<string, unknown>;
      const subject = typeof envelope.subject === 'string' ? envelope.subject : '';
      const sender = typeof envelope.sender === 'string' ? envelope.sender : '';
      const delivery = eligibleMailMetadata(subject, sender) ? await classifyMail(raw) : undefined;
      entries.push({ filename: name, delivery: delivery ?? null });
    } catch {
      // Preserve malformed entries separately so later valid messages can still be delivered.
      const quarantine = join(directory, '..', 'unreadable');
      await mkdir(quarantine, { recursive: true, mode: 0o700 });
      await rename(join(directory, name), join(quarantine, name)).catch(() => undefined);
      unreadable++;
    }
  }
  return { ok: true, entries, unreadable };
}

export async function processMailRequest(directory: string, message: unknown) {
  if (!message || typeof message !== 'object') throw new Error('Invalid mail bridge request.');
  const request = message as Request;
  if (request.type === 'ping') {
    const info = await lstat(directory);
    if (!info.isDirectory() || (info.mode & 0o077) !== 0) throw new Error('The local Mail queue is not private.');
    return { ok: true };
  }
  if (request.type === 'read') return await readQueue(directory);
  if (request.type !== 'ack' || !Array.isArray(request.filenames) || request.filenames.length > MAIL_BATCH
    || !request.filenames.every(name => typeof name === 'string' && filenamePattern.test(name))) {
    throw new Error('Invalid mail bridge request.');
  }
  for (const name of request.filenames) {
    await unlink(join(directory, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
  return { ok: true };
}

function frame(value: unknown): Buffer {
  const data = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length, 0);
  return Buffer.concat([header, data]);
}

export async function runNativeHost(directory = queueDirectory) {
  let input = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    input = Buffer.concat([input, chunk as Buffer]);
    if (input.length > maxMessage + 4) throw new Error('Mail bridge request too large.');
    if (input.length < 4) continue;
    const length = input.readUInt32LE(0);
    if (length > maxMessage) throw new Error('Mail bridge request too large.');
    if (input.length < 4 + length) continue;
    const result = await processMailRequest(directory, JSON.parse(input.subarray(4, 4 + length).toString('utf8')));
    process.stdout.write(frame(result));
    return;
  }
  if (input.length) throw new Error('Truncated mail bridge request.');
}
