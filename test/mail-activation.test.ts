import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';

const optionsUrl = 'chrome-extension://synthetic/options.html';
const id = 'synthetic';

async function background(apiAvailable: boolean) {
  let listener: (message: object, sender: object, reply: (result: Reply) => void) => void = () => {
    throw new Error('Background listener did not register.');
  };
  interface Reply {
    ok: boolean;
    error?: string;
    settings?: { mailEnabled?: boolean };
  }
  const hostCalls: string[] = [];
  const schedule = new Set<string>();
  let store: Record<string, unknown> = {};
  const chrome = {
    runtime: {
      id,
      getURL: () => optionsUrl,
      onStartup: { addListener() {} },
      onMessage: { addListener(fn: typeof listener) { listener = fn; } },
      sendNativeMessage: apiAvailable ? async (_host: string, message: { type: string }) => {
        hostCalls.push(message.type);
        return { ok: true, entries: [] };
      } : undefined,
    },
    action: { onClicked: { addListener() {} } },
    tabs: { onRemoved: { addListener() {} } },
    alarms: {
      onAlarm: { addListener() {}, hasListener: () => true },
      get: async (name: string) => schedule.has(name),
      create: async (name: string) => { schedule.add(name); },
      clear: async (name: string) => { schedule.delete(name); },
    },
    storage: {
      local: {
        setAccessLevel: async () => undefined,
        get: async () => structuredClone(store),
        set: async (value: Record<string, unknown>) => { store = structuredClone(value); },
      },
    },
  };
  const bundle = await build({ entryPoints: ['src/background.ts'], bundle: true, write: false, format: 'iife' });
  runInNewContext(bundle.outputFiles[0].text, { chrome });
  const send = (message: object) => new Promise<Reply>(resolve => listener(message, { id, url: optionsUrl + '#email' }, resolve));
  return { hostCalls, schedule, send };
}

test('loads the required Native Messaging bindings with the extension and waits for explicit activation', async () => {
  const manifest = JSON.parse(await readFile('extension/manifest.json', 'utf8')) as {
    permissions: string[];
    optional_permissions?: string[];
  };
  assert.ok(manifest.permissions.includes('nativeMessaging'));
  assert.ok(manifest.permissions.includes('alarms'));
  assert.ok(!manifest.optional_permissions?.includes('nativeMessaging'));

  const worker = await background(true);
  const initial = await worker.send({ type: 'read' });
  assert.equal(initial.settings?.mailEnabled, undefined);
  assert.deepEqual(worker.hostCalls, []);
  const enabled = await worker.send({ type: 'set-mail', enabled: true });
  assert.equal(enabled.ok, true);
  assert.deepEqual(worker.hostCalls, ['ping', 'read']);
  assert.ok(worker.schedule.has('apple-mail-import'));
  const paused = await worker.send({ type: 'set-mail', enabled: false });
  assert.equal(paused.ok, true);
  assert.equal(worker.schedule.size, 0);
});

test('explains how to recover if the running Chrome context has no native API', async () => {
  const worker = await background(false);
  const result = await worker.send({ type: 'set-mail', enabled: true });
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /Reload Job Application Tracker/);
  const status = await worker.send({ type: 'read' });
  assert.equal(status.settings?.mailEnabled, undefined);
  assert.equal(worker.schedule.size, 0);
});
