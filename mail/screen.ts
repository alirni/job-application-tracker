// These ICU-compatible expressions are also embedded in the Apple Mail rule.
export const hiringSubject = String.raw`\b(?:thank you for applying (?:to|for)\b.{0,140}\b(?:job|position|role)|your application at\b.{1,130}|job application|employment application|interview (?:invitation|scheduled|confirmation|availability|request|details|with)|(?:invitation to|schedule|book) (?:an? |your )?interview|interview for|phone screen(?:ing)?|technical assessment|coding (?:assessment|challenge|test)|take[- ]home (?:assignment|assessment|exercise|test)|employee referral|recruitment (?:update|process)|recruiting (?:update|team|process)|candidate (?:update|questionnaire)|(?:job|position) (?:offer|application update))\b`;
export const roleApplicationSubject = String.raw`\b(?:application|applying)\b.{0,130}\b(?:engineer(?:ing)?|developer|frontend|front[- ]end|backend|back[- ]end|designer|analyst|software|recruiter|technician|manager|position|role|team)\b`;
export const hiringSender = String.raw`(?:^|[<\s])(?:careers?|recruiting|recruitment|talent(?:[-_.]acquisition)?|hiring)(?:[+_.-][a-z0-9_.+-]+)?@[^\s<>]+`;
export const atsSender = String.raw`@(?:[a-z0-9-]+\.)*(?:greenhouse(?:-mail)?\.io|ashbyhq\.com|ashby-mail\.com|lever\.co|lever-mail\.com|hibob\.com|eightfold\.ai|vodafone\.com|smartrecruiters\.com|pinpointhq\.com|pinpoint\.email)(?![a-z0-9.-])`;
export const recruitmentSubject = String.raw`\b(?:application|applied|applying|interview|candidate|assessment|referral|position|job|offer)\b`;
export const unrelatedSubject = String.raw`\b(?:credit card|mortgage|bank account|rental application|housing application|visa application|loan application|scholarship application|university admission|application fee)\b`;

export function eligibleMailMetadata(subject: string, sender: string): boolean {
  const matches = (pattern: string, text: string) => new RegExp(pattern, 'i').test(text);
  if (matches(unrelatedSubject, subject)) return false;
  return matches(hiringSubject, subject)
    || matches(roleApplicationSubject, subject)
    || (matches(recruitmentSubject, subject) && (matches(atsSender, sender) || matches(hiringSender, sender)));
}
