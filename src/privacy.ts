// Public privacy policy and data deletion pages. Meta asks for both URLs before a WhatsApp
// app can be published. The text describes what this code actually stores and sends; keep
// it in step with the code when that changes.

import { esc, page } from "./views.js";

export const POLICY_UPDATED = "1 January 2027";

export interface PolicyFacts {
  /** Business that runs the service (OPERATOR_NAME); empty if not set yet. */
  operatorName: string;
  /** Contact for privacy questions and deletion requests (PRIVACY_EMAIL); empty if not set yet. */
  privacyEmail: string;
  /** Voice notes are sent to Sarvam AI for speech-to-text. */
  voiceNotes: boolean;
  /** A copy of the database goes to off-site storage each night. */
  offsiteBackups: boolean;
  hostingProvider: string;
  backupCopies: number;
  /** Operator-reported storage lifecycle rule, separate from local pruning. */
  offsiteRetentionDays: number;
}

export function policyFacts(settings: {
  operatorName?: string; privacyEmail?: string; sarvamApiKey?: string; backupS3Url?: string;
  hostingProvider?: string; backupKeep?: number; offsiteRetentionDays?: number;
}): PolicyFacts {
  return {
    operatorName: settings.operatorName ?? "", privacyEmail: settings.privacyEmail ?? "",
    voiceNotes: !!settings.sarvamApiKey, offsiteBackups: !!settings.backupS3Url,
    hostingProvider: settings.hostingProvider ?? "", backupCopies: Math.max(1, settings.backupKeep || 7),
    offsiteRetentionDays: settings.offsiteRetentionDays ?? 0,
  };
}

function retention(f: PolicyFacts): string {
  const local = `We keep up to ${f.backupCopies} local backup copies. Older copies are removed as new backups are made.`;
  const remote = Number.isSafeInteger(f.offsiteRetentionDays) && f.offsiteRetentionDays > 0
    ? `The off-site storage policy is set to expire copies after ${f.offsiteRetentionDays} days.`
    : "The off-site storage provider applies a separate retention policy. Contact us for details.";
  return `${local} Deleted records may remain in earlier backups until those copies expire or are replaced.${f.offsiteBackups ? " " + remote : ""}`;
}

const DOC_CSS = `
.doc{max-width:760px;margin:0 auto;padding:28px 18px 56px}
.doc .card{padding:28px 26px}
.doc h1{font-size:26px;margin:0 0 4px}.doc h2{font-size:17px;margin:26px 0 8px}
.doc p,.doc li{font-size:15px;line-height:1.6;color:#2a3530}.doc ul{padding-left:20px;margin:6px 0}
.doc .updated{color:var(--muted);font-size:13px;margin:0 0 18px}
.doc .foot{text-align:center;color:var(--muted);font-size:13px;margin-top:18px}
.doc .foot a{color:var(--muted)}`;

function who(f: PolicyFacts): string {
  return f.operatorName ? esc(f.operatorName) : "the business that runs this service";
}

function contact(f: PolicyFacts): string {
  return f.privacyEmail
    ? `<a href="mailto:${esc(f.privacyEmail)}">${esc(f.privacyEmail)}</a>`
    : "the clinic you messaged, who will pass your request on to us";
}

function shell(title: string, body: string): string {
  return page(title, `<style>${DOC_CSS}</style><main class="doc"><article class="card">${body}</article>
    <p class="foot"><a href="/privacy">Privacy policy</a> · <a href="/data-deletion">Delete your data</a></p></main>`);
}

export function privacyPage(f: PolicyFacts): string {
  const helpers = [
    "<li><b>Meta (WhatsApp)</b> carries the messages between you and the clinic. WhatsApp's own privacy policy applies to your use of WhatsApp.</li>",
    "<li><b>Anthropic (Claude AI)</b> reads your messages and the clinic's details to write the receptionist's replies. Under Anthropic's commercial terms, it does not use this data to train its models.</li>",
    `<li><b>${esc(f.hostingProvider || "Our hosting provider")}</b> hosts the server and the database where your information is stored.</li>`,
    f.voiceNotes ? "<li><b>Sarvam AI</b> turns voice notes into text. The audio itself is not kept by us; only the text is stored.</li>" : "",
    "<li><b>Razorpay</b>, only if the clinic asks for a deposit to confirm a booking. You pay on Razorpay's page; we never see your card, UPI or bank details, only whether the deposit was paid.</li>",
    f.offsiteBackups ? "<li><b>Off-site backup storage</b> keeps a nightly copy of the database, so it can be restored after a failure.</li>" : "",
  ].join("");
  return shell("Privacy policy", `
    <h1>Privacy policy</h1>
    <p class="updated">WhatsApp receptionist · last updated ${POLICY_UPDATED}</p>
    <p>This service answers WhatsApp messages for clinics: it replies to questions, books and changes appointments, and sends reminders.
      It is run by ${who(f)} on behalf of the clinics that use it. When you message a clinic, that clinic decides how your information is used;
      we handle it for them, as described here.</p>

    <h2>What we keep</h2>
    <ul>
      <li>Your WhatsApp phone number and profile name.</li>
      <li>The messages you send the clinic and the replies, from the receptionist or from clinic staff.</li>
      ${f.voiceNotes ? "<li>The text of your voice notes (the audio is not kept).</li>" : ""}
      <li>Appointment details: the name you give, date, time, the reason you mention, and whether you came.</li>
      <li>Reminders, follow-up messages and review requests sent to you, and whether a deposit was paid.</li>
      <li>Your preferred language for automatic messages.</li>
    </ul>

    <h2>How we use it</h2>
    <ul>
      <li>To answer your questions and book, change or cancel your appointments.</li>
      <li>To send you appointment reminders and, if the clinic uses them, follow-up reminders and a request to review the clinic on Google after a visit.</li>
      <li>To let the clinic's staff see your chat and appointments so they can help you, and take over the chat when needed.</li>
    </ul>
    <p>We do not sell your information, and we do not use it for advertising.</p>

    <h2>Who else handles it</h2>
    <ul>${helpers}</ul>

    <h2>How long we keep it</h2>
    <p>We keep your information while the clinic uses this service, so staff can see your history when you message again.
      If you ask us to delete it, we do (see below). ${retention(f)}</p>

    <h2>Your choices</h2>
    <ul>
      <li>You can stop at any time by not messaging the clinic.</li>
      <li>You can ask for a person at any time, and clinic staff will take over the chat.</li>
      <li>You can ask what information we hold about you, or ask us to delete it: <a href="/data-deletion">how to delete your data</a>.</li>
    </ul>

    <h2>Security</h2>
    <p>Only the clinic's staff can see your chats and appointments. Each staff member signs in with their own password,
      and the clinic can see who did what.</p>

    <h2>Contact</h2>
    <p>For questions about this policy or your information, contact ${contact(f)}.</p>
    <p>We may update this policy; the date at the top shows the latest version.</p>`);
}

export function deletionPage(f: PolicyFacts): string {
  return shell("Delete your data", `
    <h1>Delete your data</h1>
    <p class="updated">WhatsApp receptionist · last updated ${POLICY_UPDATED}</p>
    <p>You can ask us to delete everything this service has stored about you.</p>

    <h2>How to ask</h2>
    <ul>
      <li>${f.privacyEmail ? `Email ${contact(f)} with the subject "Delete my data"` : `Ask ${contact(f)}`}, and include
        the WhatsApp number you used and the name of the clinic; or</li>
      <li>Send the clinic a WhatsApp message saying "Please delete my data". Staff will pass it on.</li>
    </ul>
    <p>We may confirm the request with you on WhatsApp first, so nobody else can delete your information.</p>

    <h2>What we delete</h2>
    <p>Within 30 days of your request, we delete, for that clinic: your chat history, your appointments, reminders and follow-ups,
      review requests, deposit records, staff notes about your chat, and your name, number and language setting.
      ${retention(f)}</p>

    <h2>What we cannot delete</h2>
    <ul>
      <li>Messages already on your own phone, or alerts already sent to clinic staff's phones.</li>
      <li>Records that Meta (WhatsApp) or Razorpay keep under their own policies or the law.</li>
      <li>Records the clinic itself must keep by law, such as treatment records it holds outside this service. The clinic will tell you if this applies.</li>
    </ul>

    <h2>Contact</h2>
    <p>Questions: ${contact(f)}.${f.operatorName ? ` This service is run by ${esc(f.operatorName)}.` : ""}</p>`);
}
