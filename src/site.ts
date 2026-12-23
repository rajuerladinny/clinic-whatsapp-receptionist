// Public homepage for the product (served at "/"). Meta's business verification asks for a
// website that shows the business's name and contact details, matching its documents. Those
// details come from settings on Render, never from the code. Only describe features that the
// code actually has; no made-up customers, numbers or reviews.

import { esc } from "./views.js";

export interface SiteFacts {
  productName: string;
  /** Legal business name (OPERATOR_NAME); empty if not set yet. */
  businessName: string;
  businessAddress: string;
  businessPhone: string;
  contactEmail: string;
  /** Clinic id whose /demo page the site links to; empty for no demo link. */
  demoClinicId: string;
}

const LOGO = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12z"/><path d="M12 8.5v7M8.5 12h7"/></svg>`;

const ic = (d: string) => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  chat: ic('<path d="M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12z"/>'),
  calendar: ic('<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/>'),
  bell: ic('<path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 20a2 2 0 0 0 4 0"/>'),
  globe: ic('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
  hand: ic('<path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8a8 8 0 0 0 16 0v-3a2 2 0 0 0-4 0"/>'),
  chart: ic('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  mic: ic('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
  star: ic('<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>'),
  rupee: ic('<path d="M6 4h12M6 9h12M14 20 7 13h2a4.5 4.5 0 0 0 0-9"/>'),
  shield: ic('<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>'),
};

const FEATURES: [keyof typeof ICONS, string, string][] = [
  ["chat", "Answers patients day and night", "Timings, fees, location, doctors and services, from the details the clinic gives. Replies in seconds on WhatsApp, even after hours."],
  ["calendar", "Books appointments", "Finds a free slot, books it and confirms on WhatsApp. Patients can change or cancel without calling. Separate calendars for each doctor."],
  ["bell", "Reminders that cut no-shows", "Sends a reminder before each visit, follow-up reminders for return visits, and a daily summary to the clinic."],
  ["globe", "Speaks the patient's language", "English, Hindi, Telugu, Tamil, Kannada, Malayalam, Marathi, Bengali and Gujarati, including Hindi or Telugu typed in English letters."],
  ["hand", "Staff stay in control", "Hands over to staff when it should, alerts them on WhatsApp, and lets them take over any chat from the dashboard."],
  ["chart", "A clear dashboard", "Today's appointments, chats, alerts and staff activity in one place, on a phone or a laptop. Each staff member signs in with their own password."],
  ["mic", "Understands voice notes", "Patients can send a voice note instead of typing; it is turned into text and answered."],
  ["star", "More Google reviews", "After a visit, politely asks happy patients to review the clinic on Google."],
  ["rupee", "Deposits for bookings", "Optionally asks for a small deposit through Razorpay to confirm a booking."],
];

const steps = (name: string): [string, string][] => [
  ["Tell us about your clinic", "Doctors, timings, fees, services and the languages you want. We set up the receptionist with these details."],
  ["Connect your WhatsApp number", "We connect your clinic's WhatsApp Business number through Meta's official WhatsApp Business Platform."],
  [`Patients message, ${name} replies`, "Patients chat as they do today. Your staff see everything on the dashboard and step in whenever they want."],
];

const CSS = `
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif;color:#17211c;background:#fff;line-height:1.55}
a{color:#0b6e4f}img,svg{display:block}
.wrap{max-width:1120px;margin:0 auto;padding:0 20px}
nav.top{position:sticky;top:0;z-index:10;background:#ffffffe6;backdrop-filter:blur(10px);border-bottom:1px solid #e6ebe8}
nav.top .wrap{display:flex;align-items:center;gap:16px;height:64px}
.brand{display:flex;align-items:center;gap:10px;font-weight:800;font-size:19px;color:#17211c;text-decoration:none}
.brand .mark{width:36px;height:36px;border-radius:11px;display:grid;place-items:center;color:#fff;background:linear-gradient(135deg,#12a26f,#0b6e4f)}
nav.top .links{margin-left:auto;display:flex;align-items:center;gap:22px}
nav.top .links a{color:#3d4a44;text-decoration:none;font-weight:500;font-size:15px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:12px 20px;border-radius:12px;font-weight:600;font-size:15px;text-decoration:none;border:1px solid transparent;cursor:pointer}
.btn.primary{background:#0b6e4f;color:#fff}.btn.primary:hover{background:#085a40}
.btn.ghost{background:#fff;color:#0b6e4f;border-color:#cfe3da}.btn.ghost:hover{background:#f1f8f5}
nav.top .links a.btn{padding:9px 16px;color:#fff}
.hero{background:radial-gradient(1200px 500px at 85% -10%,#d7f2e6 0,transparent 60%),linear-gradient(180deg,#f2faf6,#fff);padding:64px 0 72px}
.hero .wrap{display:grid;grid-template-columns:1.1fr .9fr;gap:48px;align-items:center}
.pill{display:inline-flex;align-items:center;gap:8px;background:#e1f3ea;color:#085a40;font-weight:600;font-size:13px;padding:6px 12px;border-radius:999px}
.hero h1{font-size:46px;line-height:1.12;letter-spacing:-.02em;margin:16px 0 14px}
.hero h1 span{color:#0b6e4f}
.hero p.lead{font-size:18px;color:#4a5752;margin:0 0 26px;max-width:540px}
.cta{display:flex;gap:12px;flex-wrap:wrap}
.note{font-size:13px;color:#6b7772;margin-top:14px}
.phone{justify-self:center;width:300px;border-radius:36px;background:#101814;padding:10px;box-shadow:0 30px 60px #0b3a2a33}
.screen{border-radius:28px;overflow:hidden;background:#efe7dd}
.wa-h{background:#075e54;color:#fff;padding:14px 14px 12px;display:flex;align-items:center;gap:10px}
.wa-h .av{width:34px;height:34px;border-radius:50%;background:#ffffff2e;display:grid;place-items:center;font-weight:700;font-size:13px}
.wa-h b{display:block;font-size:14px}.wa-h small{opacity:.8;font-size:11px}
.wa-b{padding:12px 10px 16px;display:flex;flex-direction:column;gap:7px;min-height:380px}
.m{max-width:82%;padding:7px 10px 6px;border-radius:10px;font-size:13px;line-height:1.4;box-shadow:0 1px 0 #0000001a}
.m.in{background:#fff;align-self:flex-start;border-top-left-radius:3px}
.m.out{background:#d9fdd3;align-self:flex-end;border-top-right-radius:3px}
.m i{display:block;text-align:right;font-style:normal;font-size:10px;color:#667781;margin-top:2px}
.sample{align-self:center;font-size:10px;font-weight:700;letter-spacing:.06em;color:#6b5f52;background:#ffffffb3;padding:3px 9px;border-radius:999px}
section{padding:72px 0}
section h2{font-size:32px;letter-spacing:-.01em;margin:0 0 10px;text-align:center}
section p.sub{color:#5f6b66;text-align:center;max-width:620px;margin:0 auto 40px;font-size:17px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}
.card{border:1px solid #e6ebe8;border-radius:18px;padding:22px;background:#fff;transition:box-shadow .2s,transform .2s}
.card:hover{box-shadow:0 12px 30px #10201a12;transform:translateY(-2px)}
.card .i{width:44px;height:44px;border-radius:12px;display:grid;place-items:center;background:#e7f3ee;color:#0b6e4f;margin-bottom:14px}
.card h3{margin:0 0 6px;font-size:17px}.card p{margin:0;color:#5f6b66;font-size:15px}
.alt{background:#f5f8f6}
.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;counter-reset:s}
.step{background:#fff;border-radius:18px;padding:24px;border:1px solid #e6ebe8}
.step:before{counter-increment:s;content:counter(s);display:grid;place-items:center;width:36px;height:36px;border-radius:50%;background:#0b6e4f;color:#fff;font-weight:700;margin-bottom:14px}
.step h3{margin:0 0 6px;font-size:17px}.step p{margin:0;color:#5f6b66;font-size:15px}
.trust{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}
.trust div{display:flex;gap:12px;align-items:flex-start}.trust .i{flex:none;color:#0b6e4f}
.trust p{margin:0;color:#4a5752;font-size:15px}
.band{background:linear-gradient(135deg,#0b6e4f,#0e8a62);color:#fff;border-radius:24px;padding:44px;display:grid;grid-template-columns:1.2fr 1fr;gap:32px;align-items:start}
.band h2{color:#fff;text-align:left;margin-bottom:8px}.band p{color:#dff3ea;margin:0 0 18px}
.band .btn.primary{background:#fff;color:#0b6e4f}.band .btn.primary:hover{background:#eefaf4}
.contact{background:#ffffff14;border:1px solid #ffffff2e;border-radius:16px;padding:20px}
.contact dt{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#bfe6d5;margin-top:12px}.contact dt:first-child{margin-top:0}
.contact dd{margin:2px 0 0;font-weight:600;word-break:break-word}.contact a{color:#fff}
footer{padding:28px 0 40px;color:#6b7772;font-size:14px}
footer .wrap{display:flex;gap:16px;flex-wrap:wrap;align-items:center;justify-content:space-between}
footer a{color:#6b7772;margin-left:16px}
@media (max-width:900px){
 .hero .wrap,.band{grid-template-columns:1fr}.grid,.steps,.trust{grid-template-columns:1fr 1fr}
 .hero h1{font-size:36px}nav.top .links a:not(.btn){display:none}
}
@media (max-width:600px){.grid,.steps,.trust{grid-template-columns:1fr}section{padding:56px 0}.band{padding:28px}.hero{padding:40px 0 56px}}`;

function contactList(f: SiteFacts): string {
  const rows: string[] = [];
  if (f.businessName) rows.push(`<dt>Business</dt><dd>${esc(f.businessName)}</dd>`);
  if (f.businessAddress) rows.push(`<dt>Address</dt><dd>${esc(f.businessAddress)}</dd>`);
  if (f.businessPhone) rows.push(`<dt>Phone</dt><dd><a href="tel:${esc(f.businessPhone.replace(/[^\d+]/g, ""))}">${esc(f.businessPhone)}</a></dd>`);
  if (f.contactEmail) rows.push(`<dt>Email</dt><dd><a href="mailto:${esc(f.contactEmail)}">${esc(f.contactEmail)}</a></dd>`);
  return rows.length ? `<dl class="contact">${rows.join("")}</dl>` : "";
}

export function homePage(f: SiteFacts): string {
  const name = esc(f.productName);
  const demo = f.demoClinicId ? `/demo/${encodeURIComponent(f.demoClinicId)}` : "";
  const contactHref = f.contactEmail ? `mailto:${esc(f.contactEmail)}?subject=${encodeURIComponent(`${f.productName} for my clinic`)}` : "#contact";
  const by = f.businessName ? `${name} is a product of ${esc(f.businessName)}.` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${name}: a WhatsApp receptionist for clinics</title>
<meta name="description" content="${name} answers patients on WhatsApp, books appointments and sends reminders for clinics, in English and Indian languages.">
<style>${CSS}</style></head><body>
<nav class="top"><div class="wrap">
  <a class="brand" href="/"><span class="mark">${LOGO}</span>${name}</a>
  <div class="links"><a href="#features">Features</a><a href="#how">How it works</a><a href="#contact">Contact</a>
  ${demo ? `<a class="btn primary" href="${demo}">Try the demo</a>` : `<a class="btn primary" href="${contactHref}">Contact us</a>`}</div>
</div></nav>

<header class="hero"><div class="wrap">
  <div>
    <span class="pill">WhatsApp receptionist for clinics</span>
    <h1>Every patient answered.<br><span>Every slot filled.</span></h1>
    <p class="lead">${name} replies to your patients on WhatsApp, books and reschedules appointments, and sends reminders, in their own language, so your front desk can focus on the patients in front of them.</p>
    <div class="cta">
      ${demo ? `<a class="btn primary" href="${demo}">Try the live demo</a>` : ""}
      <a class="btn ${demo ? "ghost" : "primary"}" href="${contactHref}">Talk to us</a>
    </div>
    ${demo ? `<p class="note">The demo is a sample clinic. No WhatsApp needed, and nothing you type is sent to anyone.</p>` : ""}
  </div>
  <div class="phone" aria-label="Example WhatsApp chat"><div class="screen">
    <div class="wa-h"><span class="av">SC</span><div><b>Sample Clinic</b><small>Example chat</small></div></div>
    <div class="wa-b">
      <span class="sample">SAMPLE</span>
      <div class="m in">Hi, is the doctor available tomorrow evening?<i>7:42 pm</i></div>
      <div class="m out">Yes! Tomorrow evening we have 5:30, 6:00 and 6:30 free. Which time suits you?<i>7:42 pm</i></div>
      <div class="m in">6 pm please<i>7:43 pm</i></div>
      <div class="m out">Done ✅ Your appointment is booked for tomorrow at 6:00 pm. I'll send you a reminder before your visit.<i>7:43 pm</i></div>
    </div>
  </div></div>
</div></header>

<section id="features"><div class="wrap">
  <h2>Your front desk, on WhatsApp</h2>
  <p class="sub">Patients already message clinics on WhatsApp. ${name} makes sure every message gets a quick, correct answer.</p>
  <div class="grid">${FEATURES.map(([i, h, p]) => `<div class="card"><div class="i">${ICONS[i]}</div><h3>${h}</h3><p>${p}</p></div>`).join("")}</div>
</div></section>

<section id="how" class="alt"><div class="wrap">
  <h2>How it works</h2>
  <p class="sub">No app for patients to install, and nothing new for your staff to learn.</p>
  <div class="steps">${steps(name).map(([h, p]) => `<div class="step"><h3>${h}</h3><p>${p}</p></div>`).join("")}</div>
</div></section>

<section><div class="wrap">
  <h2>Built for patient trust</h2>
  <p class="sub">Clinics handle sensitive conversations. ${name} is designed with that in mind.</p>
  <div class="trust">
    <div><span class="i">${ICONS.shield}</span><p><b>Official WhatsApp platform.</b> Runs on Meta's WhatsApp Business Platform with your clinic's own number.</p></div>
    <div><span class="i">${ICONS.hand}</span><p><b>Never gives medical advice.</b> Medical questions are left to the doctor. In an emergency it tells the patient to call 108 and alerts your staff.</p></div>
    <div><span class="i">${ICONS.chart}</span><p><b>Private by design.</b> Only your staff see your chats. Patients can ask for their data to be deleted. <a href="/privacy">Privacy policy</a></p></div>
  </div>
</div></section>

<section id="contact"><div class="wrap">
  <div class="band">
    <div>
      <h2>Bring ${name} to your clinic</h2>
      <p>Tell us about your clinic and we'll show you ${name} with your own timings, doctors and languages.</p>
      <div class="cta"><a class="btn primary" href="${contactHref}">Get in touch</a>${demo ? `<a class="btn ghost" href="${demo}">Try the demo</a>` : ""}</div>
    </div>
    ${contactList(f)}
  </div>
</div></section>

<footer><div class="wrap">
  <span>© ${new Date().getFullYear()} ${f.businessName ? esc(f.businessName) : name}. ${by}</span>
  <span><a href="/privacy">Privacy policy</a><a href="/data-deletion">Delete your data</a></span>
</div></footer>
</body></html>`;
}
