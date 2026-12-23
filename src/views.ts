// Page shell, styles and small building blocks for the staff dashboard.
// Plain server-rendered HTML, built for the receptionist's phone first.

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const CSS = `
:root{--brand:#0b6e4f;--brand-dark:#085a40;--brand-tint:#e7f3ee;--ink:#17211c;--muted:#5f6b66;--line:#e6ebe8;--bg:#f4f6f5;--card:#fff;--radius:16px;--shadow:0 1px 2px #10201a0f,0 4px 14px #10201a0a}
*{box-sizing:border-box}
body{margin:0;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif;background:var(--bg);color:var(--ink);-webkit-font-smoothing:antialiased}
a{color:var(--brand)}
.top{background:linear-gradient(135deg,#0b6e4f 0%,#0a5d44 60%,#084c38 100%);color:#fff;position:sticky;top:0;z-index:10;box-shadow:0 2px 10px #0b3d2e33}
.bar{max-width:1180px;margin:0 auto;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:10px;min-width:0}
.logo{width:34px;height:34px;border-radius:10px;background:#ffffff22;display:grid;place-items:center;flex:none}
.title{font-weight:700;font-size:17px;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sub{font-size:13px;opacity:.85}
.me{display:flex;align-items:center;gap:8px;font-size:14px}
.me .avatar{background:#ffffff26;color:#fff;width:30px;height:30px;font-size:12px}
.me a,.me button{color:#fff;background:#ffffff1f;border:0;border-radius:999px;padding:6px 12px;font:inherit;font-size:13px;font-weight:600;text-decoration:none;cursor:pointer}
.me a:hover,.me button:hover{background:#ffffff33}
main{max-width:760px;margin:0 auto;padding:12px 12px 40px}
main.wide{max-width:1180px;padding:16px 16px 48px}
.back{display:inline-flex;align-items:center;gap:6px;margin:6px 4px 2px;color:var(--muted);text-decoration:none;font-size:14px;font-weight:600}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:18px;margin:12px 0;box-shadow:var(--shadow)}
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
.auth{max-width:420px;margin:0 auto;padding:9vh 14px 24px;position:relative}
.auth:before{content:"";position:fixed;left:0;right:0;top:0;height:46vh;z-index:-1;background:radial-gradient(1200px 400px at 20% -10%,#1f9d6c 0%,transparent 60%),linear-gradient(135deg,#0b6e4f 0%,#084c38 100%)}
.auth:after{content:"";position:fixed;left:0;right:0;top:46vh;height:40px;z-index:-1;background:linear-gradient(#084c3814,transparent)}
.auth .card{padding:28px 24px;border:0;border-radius:20px;box-shadow:0 10px 40px #0b3d2e2e,0 2px 6px #0b3d2e14}
.auth .logo{background:linear-gradient(135deg,#0b6e4f,#1f9d6c);color:#fff;width:52px;height:52px;border-radius:16px;margin-bottom:16px;box-shadow:0 6px 16px #0b6e4f40}
.auth .btn.primary{min-height:48px;border-radius:12px;font-size:15.5px}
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
/* navigation tabs in the top bar */
.tabs{display:flex;gap:4px;align-items:center;margin-left:auto}
.tabs a{display:inline-flex;align-items:center;gap:6px;color:#d7ece3;text-decoration:none;font-size:14px;font-weight:600;padding:7px 12px;border-radius:10px}
.tabs a:hover{background:#ffffff1a;color:#fff}
.tabs a.on{background:#fff;color:var(--brand)}
.tabs svg{flex:none}
/* day view */
.dash{display:grid;gap:16px;grid-template-columns:minmax(0,1fr)}
@media (min-width:980px){.dash{grid-template-columns:minmax(0,1.65fr) minmax(320px,1fr);align-items:start}.dash .side{position:sticky;top:84px}}
.dash .card{margin:0}.dash .col{display:flex;flex-direction:column;gap:16px;min-width:0}
.dayhead{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dayhead h1{font-size:22px;margin:0}.dayhead .sub2{color:var(--muted);font-size:14px;margin-top:2px}
.dayhead .arrows{display:flex;gap:6px}
.iconbtn{display:inline-grid;place-items:center;width:38px;height:38px;border-radius:10px;border:1px solid var(--line);background:#fff;color:var(--ink);text-decoration:none;font-size:18px;font-weight:700}
.iconbtn:hover{background:var(--brand-tint);border-color:#c4e2d5;color:var(--brand)}
.todaybtn{display:inline-flex;align-items:center;height:38px;padding:0 14px;border-radius:10px;border:1px solid var(--line);background:#fff;color:var(--brand);font-weight:700;font-size:14px;text-decoration:none}
.week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;margin-top:16px}
.wd{display:flex;flex-direction:column;align-items:center;gap:2px;padding:8px 2px 7px;border-radius:12px;text-decoration:none;color:var(--ink);border:1px solid transparent;position:relative}
.wd:hover{background:var(--bg)}
.wd small{font-size:11px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.wd b{font-size:17px;line-height:1.2}
.wd i{font-style:normal;font-size:11px;font-weight:700;min-width:20px;padding:0 6px;border-radius:999px;background:var(--bg);color:var(--muted);text-align:center}
.wd i.has{background:var(--brand-tint);color:var(--brand)}
.wd.today b{color:var(--brand)}
.wd.on{background:var(--brand);color:#fff;box-shadow:0 4px 12px #0b6e4f40}
.wd.on small{color:#cfe9de}.wd.on b{color:#fff}.wd.on i{background:#ffffff2e;color:#fff}
.tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:16px}
.tile{display:flex;align-items:center;gap:12px;padding:12px;border-radius:14px;background:var(--bg)}
.tile .ic{flex:none;width:40px;height:40px;border-radius:12px;display:grid;place-items:center}
.tile b{display:block;font-size:22px;line-height:1.1}.tile span{font-size:12.5px;color:var(--muted);font-weight:600}
.ic.g{background:#dff1e8;color:#0b6e4f}.ic.b{background:#e3e9ff;color:#3442a3}.ic.a{background:#fff1d6;color:#9a5600}.ic.r{background:#fde4e2;color:#b42318}
.tile.alert-on{background:#fff7f6}
.appts{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.appt{display:flex;gap:14px;padding:12px;border:1px solid var(--line);border-left:4px solid #8ea2ff;border-radius:14px;background:#fff;align-items:flex-start;transition:box-shadow .15s}
.appt:hover{box-shadow:0 4px 14px #10201a14}
.appt.st-confirmed{border-left-color:#2e9e5b}.appt.st-attended{border-left-color:#00897b}.appt.st-no_show{border-left-color:#e5a50a}.appt.st-cancelled{border-left-color:#c9cfcc;opacity:.72}
.appt .when{flex:none;width:64px;text-align:center;padding:8px 0;border-radius:10px;background:var(--bg);font-weight:800;font-size:17px;line-height:1.1;font-variant-numeric:tabular-nums}
.appt .when span{display:block;font-size:11px;font-weight:700;color:var(--muted);margin-top:2px}
.appt .who{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.appt .who .avatar{width:32px;height:32px;font-size:12px}
.appt .who .name{font-size:16px}
.tag{display:inline-flex;align-items:center;gap:4px;border-radius:8px;padding:2px 8px;font-size:12.5px;font-weight:600;background:var(--bg);color:#3d4944}
.appt .actions .btn{min-height:34px;border-radius:10px}
.btn.ok{color:#0b6e4f;border-color:#c4e2d5}.btn.ok:hover{background:var(--brand-tint)}
.btn.warn{color:#9a5600;border-color:#f2dcae}.btn.warn:hover{background:#fff8ea}
.emptybox{display:flex;flex-direction:column;align-items:center;gap:8px;padding:26px 10px;color:var(--muted);text-align:center}
.emptybox .ic{width:52px;height:52px;border-radius:16px;display:grid;place-items:center;background:var(--bg);color:#9aa8a2}
.chatlist{list-style:none;margin:0;padding:0}
.chatlist li a{display:flex;gap:12px;align-items:center;padding:10px 8px;margin:0 -8px;border-radius:12px;text-decoration:none;color:inherit}
.chatlist li a:hover{background:var(--bg)}
.chatlist .last{color:var(--muted);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chatlist .t{font-size:12px;color:var(--muted);white-space:nowrap;align-self:flex-start;margin-top:3px}
.hand{border:1px solid #f6d6a8;background:#fffaf2;border-radius:14px;padding:12px;display:flex;gap:10px;align-items:flex-start}
.hand+.hand{margin-top:8px}
/* page heading row */
.pagehead{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:8px 2px 0}
.pagehead h1{font-size:22px;margin:0}.pagehead .sub2{color:var(--muted);font-size:14px;margin-top:2px}
/* staff page */
.people{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.person{display:flex;gap:12px;align-items:flex-start;padding:12px;border:1px solid var(--line);border-radius:14px}
.person .who{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.person .name{font-size:16px}
.scrollbox{max-height:420px;overflow-y:auto;padding-right:4px}
/* costs page */
.cost-tiles .tile{background:#fff;border:1px solid var(--line);box-shadow:var(--shadow)}
.cost-list{list-style:none;margin:0;padding:0}
.cost-list li{padding:12px 0;border-top:1px solid var(--line)}.cost-list li:first-child{border-top:0;padding-top:2px}
.cost-row{display:flex;gap:12px;align-items:flex-start}
.cost-row .amt{text-align:right;font-weight:700;white-space:nowrap;font-variant-numeric:tabular-nums}
.cost-row .amt span{display:block;font-size:12px;font-weight:600;color:var(--muted)}
.share{height:6px;border-radius:999px;background:var(--bg);margin-top:8px;overflow:hidden}
.share i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,#0b6e4f,#34b27b);min-width:3px}
.cost-total{display:flex;justify-content:space-between;font-weight:800;font-size:17px;border-top:2px solid var(--ink);padding-top:12px;margin-top:4px}
/* chat page */
.wa-card{padding:0;overflow:hidden}
.wa-head{display:flex;align-items:center;gap:12px;padding:12px 16px;border-bottom:1px solid var(--line)}
.wa-thread{background:#efeae2 radial-gradient(#d9d2c5 1px,transparent 1.2px) 0 0/22px 22px;padding:12px 16px 16px;max-height:62vh;min-height:300px;overflow-y:auto;display:flex;flex-direction:column}
.wa-day{text-align:center;margin:10px 0 6px}.wa-day span{background:#fff;color:#54656f;font-size:12px;padding:4px 12px;border-radius:8px;box-shadow:0 1px .5px #0b141a1f}
.wa-m{position:relative;max-width:78%;width:fit-content;padding:6px 9px 7px;margin:2px 0;border-radius:8px;box-shadow:0 1px .5px #0b141a26;white-space:pre-wrap;overflow-wrap:anywhere;font-size:14.5px;line-height:1.4}
.wa-m.first{margin-top:8px}
.wa-m.patient{background:#fff;align-self:flex-start}.wa-m.patient.first{border-top-left-radius:0}
.wa-m.bot{background:#d9fdd3;align-self:flex-end}.wa-m.staff{background:#dcecff;align-self:flex-end}
.wa-m.bot.first,.wa-m.staff.first{border-top-right-radius:0}
.wa-who{display:block;font-size:12px;font-weight:700;color:#0b6e4f;margin-bottom:1px}.wa-m.staff .wa-who{color:#1d4ed8}
.wa-m a{color:#027eb5}
.wa-sp{display:inline-block;width:60px;height:1px}
.wa-t{position:absolute;right:8px;bottom:4px;font-size:11px;line-height:1;color:#667781;white-space:nowrap}
.wa-sys{align-self:center;background:#fff5c4;color:#54656f;font-size:12.5px;padding:5px 12px;border-radius:8px;margin:8px 0;text-align:center;max-width:90%}
.wa-reply{display:flex;gap:8px;align-items:flex-end;padding:10px 12px;background:#f0f2f5;border-top:1px solid var(--line)}
.wa-reply textarea{flex:1;resize:none;border:0;border-radius:22px;padding:11px 16px;font-size:15px;max-height:140px;line-height:1.35}
.wa-send{flex:none;width:46px;height:46px;border-radius:50%;border:0;background:#00a884;color:#fff;display:grid;place-items:center;cursor:pointer}
.wa-send:hover{background:#008f72}
.wa-closed{margin:0;padding:12px 16px;background:#f0f2f5;color:var(--muted);font-size:13.5px;border-top:1px solid var(--line)}
@media (max-width:640px){.wa-thread{max-height:none;padding:10px}.wa-m{max-width:88%}}
@media (max-width:640px){.tiles{gap:6px}.tile{flex-direction:column;align-items:flex-start;gap:6px;padding:10px}.tile .ic{width:32px;height:32px;border-radius:10px}.tile b{font-size:20px}
 .appt{flex-direction:column;gap:8px;padding:12px}.appt .grow{width:100%}.appt .when{width:auto;display:inline-flex;align-items:baseline;gap:4px;padding:4px 10px;font-size:14px}.appt .when span{display:inline;margin:0}.appt .actions{gap:5px}.appt .actions .btn{padding:5px 9px;font-size:13px;min-height:32px;gap:4px}.appt .actions .btn svg{width:13px;height:13px}.tile span{font-size:12px}.tabs{order:3;width:100%;margin:2px 0 0;overflow-x:auto}.tabs a{padding:6px 10px}}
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
export function topBar(clinicName: string, subtitle: string, right = "", tabs = ""): string {
  return `<header class="top"><div class="bar">
    <div class="brand"><span class="logo">${LOGO}</span><div style="min-width:0"><div class="title">${esc(clinicName)}</div><div class="sub">${esc(subtitle)}</div></div></div>
    ${tabs}${right ? `<nav class="me">${right}</nav>` : ""}</div></header>`;
}

/** Centred card for sign-in and set-password pages. */
export function authPage(title: string, clinicName: string, inner: string): string {
  return page(title, `<div class="auth"><div class="card">
    <div class="logo">${LOGO}</div>${inner}</div>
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
