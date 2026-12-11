export const crossSiteAccess: chrome.permissions.Permissions = { origins: ['https://*/*'], permissions: ['scripting'] };
const scriptId = 'cross-site-application-capture';
const matches = ['https://*/*/job/*', 'https://*/*/jobs/*', 'https://*/*/positions/*', 'https://*/*/openings/*',
  'https://*/job/*', 'https://*/jobs/*', 'https://*/positions/*', 'https://*/openings/*',
  'https://*/careers/*', 'https://*/*/careers/*', 'https://*/vacancies/*', 'https://*/*/vacancies/*',
  'https://jobs.smartrecruiters.com/oneclick-ui/company/*', 'https://*.pinpointhq.com/*/postings/*',
  'https://*.pinpointhq.com/postings/*', 'https://candidate.hr-manager.net/ApplicationForm/SinglePageApplicationForm.aspx*'];

let pendingRegistration: Promise<boolean> | undefined;

export function ensureCrossSiteRegistration(): Promise<boolean> {
  pendingRegistration ??= (async () => {
    if (!chrome.scripting || !chrome.permissions || !await chrome.permissions.contains(crossSiteAccess)) return false;
    const [registered] = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
    if (registered) {
      if (registered.matches?.length !== matches.length || !matches.every(pattern => registered.matches?.includes(pattern))) {
        await chrome.scripting.updateContentScripts([{ id: scriptId, matches, js: ['content.js'] }]);
      }
      return true;
    }
    await chrome.scripting.registerContentScripts([{
      id: scriptId,
      matches,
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
