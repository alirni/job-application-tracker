import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MAIL_HOST } from '../src/mail.ts';
import { atsSender, hiringSender, hiringSubject, recruitmentSubject, roleApplicationSubject, unrelatedSubject } from '../mail/screen.ts';

const [extensionId, address] = process.argv.slice(2);
if (process.platform !== 'darwin' || !extensionId || !/^[a-p]{32}$/.test(extensionId)
  || !address || !/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(address)) {
  throw new Error('Usage on macOS: npm run install-mail-bridge -- <chrome-extension-id> <gmail-address>');
}

const root = join(homedir(), 'Library', 'Application Support');
const support = join(root, 'Job Application Tracker');
const inbox = join(support, 'inbox');
const scriptDirectory = join(homedir(), 'Library', 'Application Scripts', 'com.apple.mail');
const chromeDirectory = join(root, 'Google', 'Chrome', 'NativeMessagingHosts');
const installedModule = join(support, 'mail-host.mjs');
const launcher = join(support, 'mail-host');
const source = join(support, 'configured-mail-rule.applescript');
const config = join(support, 'mail-config.json');
const rule = join(scriptDirectory, 'Job Application Tracker.scpt');
const temporaryRule = join(scriptDirectory, '.JobApplicationTracker-building.scpt');

const scriptTemplate = await readFile(new URL('../mail/JobApplicationTracker.applescript', import.meta.url), 'utf8');
const builtHost = new URL('../dist-mail/mail-host.mjs', import.meta.url);
await readFile(builtHost); // Validate the build before changing the local installation.
for (const path of [support, inbox, scriptDirectory, chromeDirectory]) await mkdir(path, { recursive: true, mode: 0o700 });
await chmod(support, 0o700);
await chmod(inbox, 0o700);

const installed = await readFile(config, 'utf8').then(value => JSON.parse(value) as { address?: string; startedAt?: string }, (error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error;
  return undefined;
});
const mailbox = address.toLowerCase();
if (installed?.address && installed.address !== mailbox) {
  throw new Error('The bridge already belongs to another account. Pause that rule and review its local queue before reconfiguration.');
}
const startedAt = installed?.startedAt ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const appleLiteral = (value: string) => value.replace(/[\\"]/g, '\\$&');
const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const script = scriptTemplate
  .replace('__TRACKER_ACCOUNT__', () => appleLiteral(mailbox))
  .replace('__TRACKER_INBOX__', () => appleLiteral(inbox))
  .replace('__TRACKER_START__', startedAt)
  .replace('__HIRING_SUBJECT__', () => appleLiteral(hiringSubject))
  .replace('__ROLE_APPLICATION_SUBJECT__', () => appleLiteral(roleApplicationSubject))
  .replace('__HIRING_SENDER__', () => appleLiteral(hiringSender))
  .replace('__ATS_SENDER__', () => appleLiteral(atsSender))
  .replace('__RECRUITMENT_SUBJECT__', () => appleLiteral(recruitmentSubject))
  .replace('__UNRELATED_SUBJECT__', () => appleLiteral(unrelatedSubject));
await writeFile(source, script, { mode: 0o600 });
execFileSync('/usr/bin/osacompile', ['-o', temporaryRule, source], { stdio: ['ignore', 'ignore', 'pipe'] });
await rename(temporaryRule, rule);
await copyFile(builtHost, installedModule);
await writeFile(launcher, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(installedModule)}\n`, { mode: 0o700 });
await chmod(launcher, 0o700);
await writeFile(join(chromeDirectory, MAIL_HOST + '.json'), JSON.stringify({
  name: MAIL_HOST, description: 'Local Apple Mail queue for Job Application Tracker', path: launcher,
  type: 'stdio', allowed_origins: [`chrome-extension://${extensionId}/`],
}, null, 2) + '\n', { mode: 0o600 });
await writeFile(config, JSON.stringify({ address: mailbox, startedAt }) + '\n', { mode: 0o600 });
console.log('The local bridge and Mail rule script are installed. No Apple Mail rule has been enabled.');
