# Job Application Tracker

Track job applications and measure which ones lead to an interview. The unpacked Chrome extension records supported Greenhouse, Ashby, and Lever submissions in the current Chrome profile and opens a local dashboard from its toolbar icon. This version requires no Google Cloud project, Google Sheet, or external service.

Tracking starts at launch. The two former Notion trackers informed the data model. The extension does not import historical Notion rows or backfill applications from email.

## Local workflow

- Before submitting, check the toolbar badge. Green means the extension recognizes a form in this tab. Orange means no form is detected and email import is available or being checked. Red means no form is detected and email import is paused or unavailable. The toolbar button opens the tracker to check the queue or record a submitted application manually. A green badge indicates form recognition. A page or email receipt still confirms submission.
- Enable **Backups & settings → Enable cross-site tracking** and grant Chrome HTTPS site access once to watch more career pages. Reload any application page already open. The tracker monitors qualifying careers and job URLs, and looks for a stable job identifier and recognizable application form before saving a submission attempt. LinkedIn stays email-only. Sites with custom forms or receipts can still use email recovery.

- Apply as usual on a directly hosted Greenhouse, Ashby, or Lever board. A detected submit attempt creates a **Pending Confirmation** application. A recognized receipt updates the same record to **Submitted**. Lever confirmation also needs to follow the same posting's application form in the same tab. Customized or unrecognized receipts stay pending.
- Supported hosts include the US and EU Greenhouse and Lever boards and `jobs.ashbyhq.com`. Employer-hosted embeds and external redirects are outside this release. The extension neither fills nor submits application forms.
- Register each resume file once in **Backups & settings**. The extension matches a selected file to its version by SHA-256 and keeps only the selected filename and fingerprint. If an application missed the file and you know which version you used, choose that registered version under **Edit application details**.
- Open an application to see its event history, enter country and work permit evidence, or record an explicitly supported outcome. Apple Mail import is opt-in. Missing values stay unknown.
- Save a JSON backup to preserve applications, event history, resume registrations, and the recent-window setting. Restore merges by posting and event identity. Existing evidence and resume registrations take priority on conflicts. CSV export is available for both applications and events. Removing the extension clears its local profile storage. To update it, reload the same unpacked folder instead of removing it.

## Application data

Each application has an internal ID, a provider-scoped posting ID and URL, the dates of submission attempts and confirmation, and captured posting details. It keeps the requested salary as entered and adds structured amounts, currency, pay period, and gross or net status only where supported. Recognized yes/no answers to explicit work authorization questions are captured from the submitted form. Applicant work authorization needs are recorded separately from employer support for a new work permit for a person relocating from Armenia.

The tracker keeps the location shown on a supported posting and uses recognized country and city names for country reporting. Ambiguous or multi-country locations remain unknown. A manually entered country takes precedence. If an older record has a recognized city in the country field, the city is used to determine the reporting country without rewriting the saved value.

The tracker can capture a clear English statement about visa or work permit sponsorship from a supported job description. The application keeps the statement and links it to the posting. If the form lacks a location or description, open the posting first and continue in the same tab within 30 minutes. Conditional, conflicting, and unrecognized statements stay unknown. Use the application details to correct the recorded status or to add evidence from a company policy.

Hiring events retain the occurrence date, recording date, source, and evidence. Referral requested, reported by an employee, and confirmed by the employer are separate events. Scheduled interviews also keep their start time.

## Dashboard

Filter by hiring platform, application channel, submission date, resume version, country, employer work permit support, evidence source, and referral status. Search results by employer, role, or job ID.

| Metric | Calculation |
| --- | --- |
| Confirmed applications | One count per confirmed application. Pending confirmations are shown separately across all dates. |
| Interview invitations | One count per confirmed application with an invitation or scheduling notice. A later rejection leaves the invitation in the count. |
| Interview invitation rate | Invited applications divided by confirmed applications in the same cohort. A cohort without confirmed applications has no rate. |
| Rejected before interview | An explicit rejection with no interview invitation or scheduling notice at or before the rejection. |
| No response | A confirmed application with no substantive employer reply. A submission receipt alone is not a reply. |
| Time to first reply | Median elapsed days from confirmed submission to the first substantive employer reply, with the number of timed applications. |
| Recent confirmed | Applications submitted within the configurable recent window. The default is 14 days. |

The **Resume 8.0 with documented work permit support** cohort requires either an explicit posting commitment or an applicable company policy plus an evidence reference or statement. It uses the selected platform, application channel, date, country, evidence source, and referral filters with the resume version and work permit support fixed.

## Build and install

Use Node.js 24 or later.

```sh
npm ci
npm run typecheck
npm test
npm run build
```

In `chrome://extensions`, enable **Developer mode**, select **Load unpacked**, and choose this repository's `dist` folder. If it is already installed from that folder, use **Reload** on its card and open the dashboard again. Real records and downloaded backups belong outside this public repository.

## Apple Mail on macOS

The email bridge works with a Gmail account in Apple Mail, including a regular personal inbox. It requires no Google Cloud project. The Mail rule script checks the configured account and installation time, then screens the subject and sender before it reads any message body. A personal inbox may contain hiring messages with generic subjects or unexpected senders that this filter skips. Chrome loads its local bridge and alarm capabilities when the extension loads. Selecting **Enable Apple Mail bridge** in the dashboard starts the local checks. Keep Mail and Chrome running for automatic processing on this Mac.

### Set up the rule

1. Add the Gmail account you use for job applications to Apple Mail. Gmail can be added through **Sign in with Google** in Apple Mail.
2. Build the project, copy the installed extension ID from `chrome://extensions`, and run the installer from the repository. Use the exact address configured in Mail. The installer compiles the AppleScript and registers the native messaging host for this extension ID. It does not enable any Mail rule.

   ```sh
   npm run build
   npm run install-mail-bridge -- <chrome-extension-id> <gmail-address>
   ```
3. In **Mail → Settings → Rules**, create a rule for that account only. Choose **Run AppleScript → Job Application Tracker**. If Mail offers to apply the rule to existing messages, choose **Don't Apply**.
4. Open **Email review** in the extension and select **Enable Apple Mail bridge**. Test a newly received message addressed to the configured account before relying on real hiring mail. To fully pause intake, disable the rule in Mail as well as pausing Chrome import.

### How email processing works

- A short, private local queue holds the message long enough to classify it. Only message text for likely hiring messages and the two thread headers enter the queue. Chrome stores outcomes, message references, and review summaries. It does not store the full mail body or attachments. A queue file is removed after Chrome records or reviews its outcome. Unreadable queue files are kept separately in the local Application Support directory for inspection.
- The tracker first looks for a supported posting link or a known email reply thread, then requires a confident and unique employer and job title match. An explicit receipt with one recognized posting link, including a direct LinkedIn posting link, can recover an application that the browser did not see. A receipt without a link can create an application after you enter the employer and job title in review. Unclear messages remain in **Email review** and can be linked or dismissed. Email-only records keep unknown resume, salary, and channel values unless supported.
- HiBob application acknowledgments can create email-only records when the receipt names the employer and role. The tracker ignores private candidate-session links.
- Email receipts can also recover a submission when they give one recognizable public job link or explicitly name both the employer and the position. Unrecognized candidate-session links are ignored.
- Explicit interview invites, assessment requests, rejections, referral confirmations, and employee-reported referrals become events. If a scheduled interview's start time is unclear, the email remains in review. The receipt and page confirmation can both be retained as evidence for the same application. Repeated delivery of the same message is deduplicated.
- Chrome queries the local bridge about every two minutes while open. The rule processes new messages only. Neither the host nor the extension uses a network API.

See [Apple Mail rule scripting](https://support.apple.com/en-lamr/guide/mail/mlhlp1120/mac) and [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging).
