const access: chrome.permissions.Permissions = { origins: ['https://*/*'], permissions: ['scripting'] };
const scriptId = 'cross-site-application-capture';

export async function crossSiteEnabled(): Promise<boolean> {
  if (!chrome.scripting || !chrome.permissions) return false;
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  return registered.length > 0 && await chrome.permissions.contains(access);
}

export async function setCrossSiteEnabled(enabled: boolean): Promise<void> {
  if (enabled) {
    if (!await chrome.permissions.request(access)) throw new Error('Chrome did not grant access to additional sites.');
    if (await crossSiteEnabled()) return;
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
    return;
  }
  const registered = await chrome.scripting?.getRegisteredContentScripts({ ids: [scriptId] }) ?? [];
  if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
  await chrome.permissions.remove(access);
}
