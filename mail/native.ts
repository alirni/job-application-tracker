import { runNativeHost } from './host.ts';

await runNativeHost().catch(() => {
  const reply = Buffer.from(JSON.stringify({ ok: false, error: 'Could not access the local Apple Mail queue.' }));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(reply.length, 0);
  process.stdout.write(Buffer.concat([length, reply]));
});
