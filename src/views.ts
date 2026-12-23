// Page shell, styles and small building blocks for the staff dashboard.
// Plain server-rendered HTML, built for the receptionist's phone first.

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const CSS = `
:root{--brand:#0b6e4f;--brand-dark:#085a40;--brand-tint:#e7f3ee;--ink:#17211c;--muted:#5f6b66;--line:#e3e8e5;--bg:#f3f5f4;--card:#fff;--radius:14px}
*{box-sizing:border-box}
body{margin:0;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif;background:var(--bg);color:var(--ink);-webkit-font-smoothing:antialiased}
a{color:var(--brand)}
.top{background:var(--brand);color:#fff}
.bar{max-width:760px;margin:0 auto;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:10px;min-width:0}
.logo{width:34px;height:34px;border-radius:10px;background:#ffffff22;display:grid;place-items:center;flex:none}
.title{font-weight:700;font-size:17px;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sub{font-size:13px;opacity:.85}
.me{display:flex;align-items:center;gap:8px;font-size:14px}
.me .avatar{background:#ffffff26;color:#fff;width:30px;height:30px;font-size:12px}
.me a,.me button{color:#fff;background:#ffffff1f;border:0;border-radius:999px;padding:6px 12px;font:inherit;font-size:13px;font-weight:600;text-decoration:none;cursor:pointer}
.me a:hover,.me button:hover{background:#ffffff33}
main{max-width:760px;margin:0 auto;padding:12px 12px 40px}
.back{display:inline-flex;align-items:center;gap:6px;margin:6px 4px 2px;color:var(--muted);text-decoration:none;font-size:14px;font-weight:600}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:16px;margin:12px 0;box-shadow:0 1px 2px #10201a0d}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:0}
.count{background:var(--bg);color:var(--muted);border-radius:999px;padding:1px 9px;font-size:13px;font-weight:600;margin-left:6px}
.muted{color:var(--muted)}.small{font-size:13px}
.list{list-style:none;margin:0;padding:0}
.list>li{display:flex;gap:12px;padding:12px 0;border-top:1px solid var(--line);align-items:flex-start}
.list>li:first-child{border-top:0;padding-top:4px}
.grow{flex:1;min-width:0}
.name{font-weight:600}
.meta{color:var(--muted);font-size:13px;margin-top:2px;overflow:hidden;text-overflow:ellipsis}
.meta a{color:var(--muted)}
.actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.time{flex:none;width:58px;font-weight:700;font-size:16px;line-height:1.1;font-variant-numeric:tabular-nums}
.time span{display:block;font-size:12px;font-weight:600;color:var(--muted)}
.avatar{flex:none;width:38px;height:38px;border-radius:50%;display:grid;place-items:center;font-weight:700;font-size:14px;background:var(--brand-tint);color:var(--brand)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:7px 14px;border-radius:9px;border:1px solid var(--line);background:#fff;color:var(--ink);font:inherit;font-size:14px;font-weight:600;text-decoration:none;cursor:pointer;white-space:nowrap}
.btn:hover{border-color:#c5cfca;background:#fafbfa}
.btn.primary{background:var(--brand);border-color:var(--brand);color:#fff}.btn.primary:hover{background:var(--brand-dark)}
.btn.danger{color:#b42318;border-color:#f3c9c4}.btn.danger:hover{background:#fef3f2}
.btn.wa{background:#1f9d55;border-color:#1f9d55;color:#fff}
.btn.block{width:100%;min-height:46px;font-size:15px}
.btn.sm{min-height:32px;padding:5px 11px;font-size:13px}
form.inline{display:inline}
.pill{display:inline-block;border-radius:999px;padding:2px 9px;font-size:12px;font-weight:600;background:#eef1f0;color:#4a5550;vertical-align:1px}
.s-booked{background:#eef2ff;color:#3442a3}.s-confirmed{background:#e6f4ea;color:#1e7b3c}.s-attended{background:#e0f2f1;color:#00695c}
.s-no_show{background:#fff4e5;color:#9a5600}.s-cancelled{background:#f1f1f1;color:#6b6b6b;text-decoration:line-through}
.followup{margin-top:4px}.followup-form{display:flex;gap:6px;margin-top:6px;align-items:center}
.followup-form select{width:auto;flex:1;min-width:0;padding:7px 10px;font-size:14px}
.pay-ok{background:#e6f4ea;color:#1e7b3c}.pay-wait{background:#fff4e5;color:#9a5600}.pay-off{background:#f1f1f1;color:#6b6b6b}
.review{color:#00695c}.r-pending{color:#6b6b6b}.r-failed{color:#b42318}
.k-urgent{background:#fde8e8;color:#b42318}.k-complaint,.k-patient_request{background:#fff4e5;color:#9a5600}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;background:#1e9e5a;vertical-align:1px}.dot.wait{background:#e5a50a}
.daynav{display:flex;align-items:center;gap:8px}
.daynav .day{flex:1;text-align:center;font-weight:700}
.daynav .day small{display:block;font-weight:500;color:var(--muted);font-size:12px}
.kpis{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
.kpi{flex:1 1 140px;border:1px solid var(--line,#dfe4e2);border-radius:12px;padding:12px}
.kpi-num{font-size:24px;font-weight:700;color:var(--brand,#0b7250)}
.kpi-label{font-size:13px;color:var(--muted)}
table.costs{width:100%;border-collapse:collapse}
table.costs td{padding:10px 0;border-top:1px solid var(--line,#dfe4e2);vertical-align:top}
table.costs tr:first-child td{border-top:0}
table.costs td.amt{text-align:right;white-space:nowrap;font-weight:600;padding-left:12px}
table.costs tfoot td{border-top:2px solid var(--ink,#1b2b26);font-weight:700}
.chips{display:flex;gap:6px;overflow-x:auto;margin:12px -2px 0;padding:2px;scrollbar-width:none}
.chip{flex:none;display:inline-flex;align-items:center;gap:6px;min-height:34px;padding:5px 12px;border-radius:999px;border:1px solid var(--line,#dfe4e2);background:#fff;color:inherit;text-decoration:none;font-size:13px;font-weight:600}
.chip span{font-weight:500;color:var(--muted)}
.chip.on{background:var(--brand,#0b7250);border-color:var(--brand,#0b7250);color:#fff}
.chip.on span{color:#d9efe6}
.meta .doc{font-weight:600;color:var(--ink,#1d2621)}
.lang-form{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.lang-form label{flex:1 1 100%;font-weight:600;font-size:14px}
.lang-form select{flex:1;min-height:36px}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0 4px}
.stat{background:var(--bg);border-radius:10px;padding:8px 10px}.stat b{display:block;font-size:20px;line-height:1.2}.stat span{font-size:12px;color:var(--muted)}
.empty{color:var(--muted);text-align:center;padding:14px 0}
label{display:block;margin:12px 0 6px;font-size:13px;font-weight:600}
input[type=text],input[type=tel],input[type=password],select,textarea{width:100%;font:inherit;font-size:16px;padding:11px 12px;border:1px solid #cfd8d3;border-radius:10px;background:#fff;color:var(--ink)}
input:focus,select:focus,textarea:focus{outline:0;border-color:var(--brand);box-shadow:0 0 0 3px #0b6e4f26}
.alert{padding:10px 12px;border-radius:10px;font-size:14px;margin:0 0 12px}
.alert.error{background:#fef3f2;color:#b42318;border:1px solid #f3c9c4}
.alert.note{background:#fffaeb;color:#7a4b00;border:1px solid #f5dfa3}
.alert.ok{background:var(--brand-tint);color:var(--brand-dark);border:1px solid #c4e2d5}
.auth{max-width:400px;margin:8vh auto 0;padding:0 12px}
.auth .card{padding:24px 20px}
.auth .logo{background:var(--brand-tint);width:48px;height:48px;border-radius:14px;margin-bottom:14px}
.auth p.muted{margin:4px 0 8px}
.linkbox{display:flex;gap:8px;align-items:stretch;margin:12px 0}
.linkbox code{flex:1;min-width:0;background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:10px;font-size:13px;word-break:break-all}
.linkbox .btn{align-self:center}
.success{width:44px;height:44px;border-radius:50%;background:var(--brand-tint);display:grid;place-items:center;margin-bottom:10px}
.timeline{list-style:none;margin:0;padding:0}
.timeline li{position:relative;padding:0 0 14px 22px;font-size:14px}
.timeline li:before{content:"";position:absolute;left:5px;top:7px;width:8px;height:8px;border-radius:50%;background:var(--brand)}
.timeline li:after{content:"";position:absolute;left:8.5px;top:17px;bottom:0;width:1px;background:var(--line)}
.timeline li:last-child:after{display:none}
.timeline .when{display:block;font-size:12px;color:var(--muted)}
.banner{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;border-radius:var(--radius);padding:12px 14px;margin:12px 0;font-weight:600}
.banner.bot{background:var(--brand-tint);color:var(--brand-dark)}.banner.staff{background:#fff4e5;color:#7a4b00}
.chat{display:flex;flex-direction:column;gap:6px}
.msg{max-width:85%;padding:8px 11px;border-radius:12px;white-space:pre-wrap;font-size:14px;box-shadow:0 1px 1px #0000000d}
.msg .who{display:block;font-size:11px;font-weight:600;color:var(--muted);margin-bottom:2px}
.msg.patient{background:#fff;border:1px solid var(--line);align-self:flex-start;border-top-left-radius:4px}
.msg.bot{background:#dcf8c6;align-self:flex-end;border-top-right-radius:4px}
.msg.staff{background:#d8ebff;align-self:flex-end;border-top-right-radius:4px}
.msg.system{background:#fffaeb;color:#7a4b00;align-self:center;font-size:12px;text-align:center}
@media (max-width:420px){.me .name-label{display:none}.time{width:50px}}
`;

const LOGO = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12z"/><path d="M12 8.5v7M8.5 12h7"/></svg>`;
export const CHECK = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#0b6e4f" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;

export function page(title: string, body: string, script = ""): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#0b6e4f">
<title>${esc(title)}</title><style>${CSS}</style></head><body>${body}${script ? `<script>${script}</script>` : ""}</body></html>`;
}

/** Green top bar: clinic name and page name on the left, the signed-in person on the right. */
export function topBar(clinicName: string, subtitle: string, right = ""): string {
  return `<header class="top"><div class="bar">
    <div class="brand"><span class="logo">${LOGO}</span><div style="min-width:0"><div class="title">${esc(clinicName)}</div><div class="sub">${esc(subtitle)}</div></div></div>
    ${right ? `<nav class="me">${right}</nav>` : ""}</div></header>`;
}

/** Centred card for sign-in and set-password pages. */
export function authPage(title: string, clinicName: string, inner: string): string {
  return page(title, `<div class="auth"><div class="card">
    <div class="logo" style="color:#0b6e4f">${LOGO}</div>${inner}</div>
    <p class="muted small" style="text-align:center">${esc(clinicName)} · WhatsApp receptionist</p></div>`);
}

export function initials(name: string | null | undefined): string {
  const words = String(name ?? "").replace(/^(dr|mr|mrs|ms)\.?\s+/i, "").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return (words.slice(0, 2).map((w) => [...w][0]).join("") || "?").toUpperCase();
}

const STATUS_LABEL: Record<string, string> = { booked: "Booked", confirmed: "Confirmed", cancelled: "Cancelled", attended: "Came", no_show: "No-show" };
export const statusPill = (s: string) => `<span class="pill s-${esc(s)}">${STATUS_LABEL[s] ?? esc(s)}</span>`;
const KIND_LABEL: Record<string, string> = { urgent: "Urgent", complaint: "Complaint", patient_request: "Wants a person", unanswered: "Unanswered", other: "Other" };
export const kindPill = (k: string) => `<span class="pill k-${esc(k)}">${KIND_LABEL[k] ?? esc(k)}</span>`;

export const COPY_SCRIPT = `document.querySelectorAll("[data-copy]").forEach(function(b){b.addEventListener("click",function(){
navigator.clipboard.writeText(b.getAttribute("data-copy")).then(function(){var t=b.textContent;b.textContent="Copied";setTimeout(function(){b.textContent=t},1500)})})})`;
