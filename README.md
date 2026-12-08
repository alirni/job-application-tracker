# Job Application Tracker

Track job applications and measure which ones lead to an interview. The unpacked Chrome extension records supported Greenhouse, Ashby, and Lever submissions in the current Chrome profile and opens a local dashboard from its toolbar icon. This version requires no Google Cloud project, Google Sheet, or external service.

Tracking starts at launch. The two former Notion trackers informed the data model. The extension does not import historical Notion rows or backfill applications from email.

## Local workflow

- Apply as usual on a directly hosted Greenhouse, Ashby, or Lever board. A detected submit attempt creates a **Pending Confirmation** application. A recognized receipt updates the same record to **Submitted**. Lever confirmation also needs to follow the same posting's application form in the same tab. Customized or unrecognized receipts stay pending.
- Supported hosts include the US and EU Greenhouse and Lever boards and `jobs.ashbyhq.com`. Employer-hosted embeds and external redirects are outside this release. The extension neither fills nor submits application forms.
- Register each resume file once in **Backups & settings**. The extension matches a selected file to its version by SHA-256 and keeps only the selected filename and fingerprint. Unknown versions remain unknown.
- Open an application to see its event history, enter country and work permit evidence, or record an explicitly supported outcome. Apple Mail import is opt-in. Missing values stay unknown.
- Save a JSON backup to preserve applications, event history, resume registrations, and the recent-window setting. Restore merges by posting and event identity. Existing evidence and resume registrations take priority on conflicts. CSV export is available for both applications and events. Removing the extension clears its local profile storage. To update it, reload the same unpacked folder instead of removing it.

## Application data

Each application has an internal ID, a provider-scoped posting ID and URL, the dates of submission attempts and confirmation, and captured posting details. The current release tracks the employer-site channel. It keeps the requested salary as entered and adds structured amounts, currency, pay period, and gross or net status only where supported. Applicant work authorization needs are recorded separately from employer support for a new work permit for a person relocating from Armenia.

Hiring events retain the occurrence date, recording date, source, and evidence. Referral requested, reported by an employee, and confirmed by the employer are separate events. Scheduled interviews also keep their start time.

## Dashboard

Filter by hiring platform, submission date, resume version, country, employer work permit support, evidence source, and referral status. Search results by employer, role, or job ID.

| Metric | Calculation |
| --- | --- |
| Confirmed applications | One count per confirmed application. Pending confirmations are shown separately across all dates. |
| Interview invitations | One count per confirmed application with an invitation or scheduling notice. A later rejection leaves the invitation in the count. |
| Interview invitation rate | Invited applications divided by confirmed applications in the same cohort. A cohort without confirmed applications has no rate. |
| Rejected before interview | An explicit rejection with no interview invitation or scheduling notice at or before the rejection. |
| No response | A confirmed application with no substantive employer reply. A submission receipt alone is not a reply. |
| Time to first reply | Median elapsed days from confirmed submission to the first substantive employer reply, with the number of timed applications. |
| Recent confirmed | Applications submitted within the configurable recent window. The default is 14 days. |

The **Resume 8.0 with documented work permit support** cohort requires either an explicit posting commitment or an applicable company policy plus an evidence reference or statement. It uses the selected platform, date, country, evidence source, and referral filters with the resume version and work permit support fixed.

## Build and install

Use Node.js 24 or later.

```sh
npm ci
npm run typecheck
npm test
npm run build
```

In `chrome://extensions`, enable **Developer mode**, select **Load unpacked**, and choose this repository's `dist` folder. If it is already installed from that folder, use **Reload** on its card and open the dashboard again. Real records and downloaded backups belong outside this public repository.
