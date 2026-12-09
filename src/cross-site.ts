export const crossSiteAccess: chrome.permissions.Permissions = { origins: ['https://*/*'], permissions: ['scripting'] };
const scriptId = 'cross-site-application-capture';

export async function crossSiteEnabled(): Promise<boolean> {
  if (!chrome.scripting || !chrome.permissions) return false;
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  return registered.length > 0 && await chrome.permissions.contains(crossSiteAccess);
}

let pendingRegistration: Promise<boolean> | undefined;

export function ensureCrossSiteRegistration(): Promise<boolean> {
  pendingRegistration ??= (async () => {
    if (!chrome.scripting || !chrome.permissions || !await chrome.permissions.contains(crossSiteAccess)) return false;
    if (await crossSiteEnabled()) return true;
    await chrome.scripting.registerContentScripts([{
      id: scriptId,
      matches: ['https://*/*/job/*', 'https://*/*/jobs/*', 'https://*/*/positions/*', 'https://*/*/openings/*',
        'https://*/job/*', 'https://*/jobs/*', 'https://*/positions/*', 'https://*/openings/*',
        'https://*/careers/*', 'https://*/*/careers/*', 'https://*/vacancies/*', 'https://*/*/vacancies/*'],
      excludeMatches: [
        'https://*.linkedin.com/*', 'https://*.greenhouse.io/*', 'https://jobs.ashbyhq.com/*',
        'https://jobs.lever.co/*', 'https://jobs.eu.lever.co/*',
      ],
      js: ['content.js'],
      runAt: 'document_start',
      persistAcrossSessions: true,
    }]);
    return true;
  })().finally(() => { pendingRegistration = undefined; });
  return pendingRegistration;
}

export async function disableCrossSiteTracking(): Promise<void> {
  if (pendingRegistration) await pendingRegistration.catch(() => undefined);
  const registered = await chrome.scripting?.getRegisteredContentScripts({ ids: [scriptId] }) ?? [];
  if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
  await chrome.permissions.remove(crossSiteAccess);
}
