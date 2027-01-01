// The demo chat page (/demo/<clinicId>), made to look like a WhatsApp chat on a phone, because
// it is what doctors see on sales visits. On a laptop the chat stays phone-width in the middle.
import type { ClinicProfile } from "./clinic.js";
import { esc, initials } from "./views.js";

/**
 * Formatting for the demo page, kept as plain browser JavaScript so the page and the tests run
 * the very same code (a compiled TypeScript function cannot be copied into a page safely).
 *
 * waFormat: WhatsApp's text formatting as HTML (*bold*, _italic_, ~strike~, ```mono```, links).
 * It escapes first, so nothing the AI or a patient writes can become HTML. A marker must hug the
 * words, as in WhatsApp, and stays on one line.
 *
 * timeChoices: free times listed one per line ("- 10:00 AM", "2. 5:30 PM") become tappable pills:
 * they leave the bubble and come back as quick choices. Needs two or more such lines. Real
 * WhatsApp allows only 3 reply buttons, so in real chats the times stay as a list.
 */
const CLIENT_JS = String.raw`
function waFormat(text) {
  var out = String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  function wrap(s, mark, tag) {
    var m = "\\" + mark;
    return s.replace(new RegExp("(^|[\\s(])" + m + "(?=\\S)([^\\n]*?\\S)" + m + "(?=$|[\\s.,:;!?)])", "gm"), "$1<" + tag + ">$2</" + tag + ">");
  }
  out = out.replace(/` + "```([\\s\\S]+?)```" + String.raw`/g, "<code>$1</code>");
  out = wrap(out, "*", "b");
  out = wrap(out, "_", "i");
  out = wrap(out, "~", "s");
  return out.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,:;!?)]/g, function (u) { return '<a href="' + u + '" target="_blank" rel="noopener">' + u + "</a>"; });
}
function timeChoices(text) {
  var line = /^\s*(?:[-•*]|\d{1,2}[.)])\s*(\d{1,2}[:.]\d{2}(?:\s?[APap]\.?[Mm]\.?)?)\s*$/;
  var times = [];
  var kept = String(text).split("\n").filter(function (l) {
    var m = line.exec(l);
    if (m) times.push(m[1].replace(/(\d)\.(\d)/, "$1:$2").replace(/\s*([ap])\.?m\.?$/i, function (_x, ap) { return " " + ap.toUpperCase() + "M"; }));
    return !m;
  });
  if (times.length < 2) return { text: String(text), times: [] };
  return { text: kept.join("\n").replace(/\n{3,}/g, "\n\n").trim(), times: times };
}
`;

const client = new Function(`${CLIENT_JS}; return { waFormat: waFormat, timeChoices: timeChoices };`)() as {
  waFormat(text: string): string;
  timeChoices(text: string): { text: string; times: string[] };
};
export const waFormat = client.waFormat;
export const timeChoices = client.timeChoices;

export function demoPage(clinic: ClinicProfile): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#075e54"><title>${esc(clinic.name)} · WhatsApp demo</title><style>
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{font:15px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans","Noto Sans Telugu","Noto Sans Devanagari",sans-serif;color:#111b21;background:#d1d7db}
.phone{display:flex;flex-direction:column;height:100%;max-width:480px;margin:0 auto;background:#efeae2;position:relative;overflow:hidden}
@media (min-width:600px){body{padding:24px 0}.phone{height:calc(100% - 0px);max-height:860px;border-radius:18px;box-shadow:0 8px 30px #0003}}
.top{display:flex;align-items:center;gap:10px;background:#075e54;color:#fff;padding:10px 12px;padding-top:max(10px,env(safe-area-inset-top))}
.av{flex:none;width:40px;height:40px;border-radius:50%;background:#dfe5e7;color:#075e54;display:grid;place-items:center;font-weight:700}
.who{min-width:0}.who b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:16px}
.who span{font-size:13px;opacity:.85}
#log{flex:1;overflow-y:auto;padding:10px 4% 12px;background-color:#efeae2;
 background-image:radial-gradient(#d9d2c5 1px,transparent 1px);background-size:22px 22px}
.day,.note{display:table;margin:8px auto;padding:5px 12px;border-radius:8px;font-size:12.5px;text-align:center;box-shadow:0 1px .5px #0b141a22}
.day{background:#fff;color:#54656f}.note{background:#ffeecd;color:#54656f;max-width:85%}
.m{position:relative;max-width:82%;width:fit-content;padding:6px 8px 6px 9px;margin:2px 0;border-radius:8px;box-shadow:0 1px .5px #0b141a26;white-space:pre-wrap;overflow-wrap:anywhere}
.m+.m.first{margin-top:8px}
.me{background:#d9fdd3;margin-left:auto}.bot{background:#fff}
.me.first{border-top-right-radius:0}.bot.first{border-top-left-radius:0}
.me.first::after,.bot.first::after{content:"";position:absolute;top:0;width:8px;height:13px}
.me.first::after{right:-8px;background:linear-gradient(225deg,transparent 50%,#d9fdd3 50%)}
.bot.first::after{left:-8px;background:linear-gradient(135deg,transparent 50%,#fff 50%)}
.meta{position:absolute;right:8px;bottom:4px;font-size:11px;line-height:1;color:#667781;white-space:nowrap}
.sp{display:inline-block;width:56px;height:1px}.me .sp{width:74px}
.tick{color:#53bdeb;margin-left:3px}
.m code{font:13px ui-monospace,Menlo,monospace}.m a{color:#027eb5}
.btns{display:flex;flex-direction:column;margin:2px 0 6px;max-width:82%;gap:2px}
.btns button{background:#fff;border:0;border-radius:8px;padding:9px;color:#008069;font:inherit;font-weight:600;cursor:pointer;box-shadow:0 1px .5px #0b141a26}
.btns button:disabled{color:#8696a0;cursor:default}
.pills{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 8px;max-width:90%}
.pills button{border:1px solid #00a884;background:#fff;color:#008069;border-radius:999px;padding:7px 14px;font:inherit;font-weight:600;cursor:pointer;box-shadow:0 1px .5px #0b141a1a}
.pills button:hover{background:#e7fce3}
.pills button:disabled{border-color:#d1d7db;color:#8696a0;cursor:default;background:#fff}
.pills button.picked{background:#00a884;border-color:#00a884;color:#fff}
.typing{display:none;width:fit-content;background:#fff;border-radius:8px;border-top-left-radius:0;padding:10px 12px;margin:8px 0 2px;box-shadow:0 1px .5px #0b141a26}
.typing i{display:inline-block;width:7px;height:7px;margin:0 2px;border-radius:50%;background:#8696a0;animation:dot 1.2s infinite}
.typing i:nth-child(2){animation-delay:.2s}.typing i:nth-child(3){animation-delay:.4s}
@keyframes dot{0%,60%,100%{opacity:.3}30%{opacity:1}}
form{display:flex;align-items:flex-end;gap:6px;padding:6px 6px max(6px,env(safe-area-inset-bottom));background:transparent}
#t{flex:1;min-height:44px;max-height:120px;resize:none;border:0;border-radius:22px;padding:11px 16px;font:inherit;background:#fff;box-shadow:0 1px .5px #0b141a26;outline:none}
form button{flex:none;width:44px;height:44px;border:0;border-radius:50%;background:#00a884;color:#fff;display:grid;place-items:center;cursor:pointer}
form button:disabled{opacity:.6}
</style></head><body><div class="phone">
<header class="top"><div class="av">${esc(initials(clinic.name))}</div>
 <div class="who"><b>${esc(clinic.name)}</b><span id="status">online</span></div></header>
<div id="log" aria-live="polite">
 <div class="note">Use fictional details only. The AI may process your messages, but no real messages are sent. This chat expires after 30 minutes of inactivity.</div>
 <div class="day">Today</div>
 <div class="typing" id="typing"><i></i><i></i><i></i></div>
</div>
<form id="f"><textarea id="t" rows="1" placeholder="Message" aria-label="Message" autocomplete="off"></textarea>
 <button id="go" aria-label="Send"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 21l21-9L2 3v7l15 2-15 2z"/></svg></button></form>
</div><script>
${CLIENT_JS}
var log = document.getElementById("log"), typing = document.getElementById("typing");
var status = document.getElementById("status"), input = document.getElementById("t"), go = document.getElementById("go");
var last = "";
function time(){return new Date().toLocaleTimeString([], {hour:"numeric", minute:"2-digit"});}
function choices(times){
  var row = document.createElement("div"); row.className = "pills";
  times.forEach(function(t){
    var x = document.createElement("button"); x.type = "button"; x.textContent = t;
    x.onclick = function(){ row.querySelectorAll("button").forEach(function(y){ y.disabled = true; }); x.classList.add("picked"); send(t); };
    row.appendChild(x);
  });
  log.insertBefore(row, typing);
  last = "";
}
function add(text, who, buttons){
  var picks = who === "bot" ? timeChoices(text) : { text: text, times: [] };
  text = picks.text;
  var d = document.createElement("div");
  d.className = "m " + who + (last === who ? "" : " first");
  last = who;
  d.innerHTML = waFormat(text) + '<span class="sp"></span><span class="meta">' + time() + (who === "me" ? '<span class="tick">✓✓</span>' : "") + "</span>";
  log.insertBefore(d, typing);
  if (buttons && buttons.length){
    var row = document.createElement("div"); row.className = "btns";
    buttons.forEach(function(b){
      var x = document.createElement("button"); x.type = "button"; x.textContent = b.title;
      x.onclick = function(){ row.querySelectorAll("button").forEach(function(y){ y.disabled = true; }); send("", b.id, b.title); };
      row.appendChild(x);
    });
    log.insertBefore(row, typing);
    last = "";
  }
  if (picks.times.length) choices(picks.times);
  log.scrollTop = log.scrollHeight;
}
function busy(on){ typing.style.display = on ? "block" : "none"; status.textContent = on ? "typing…" : "online"; go.disabled = on; log.scrollTop = log.scrollHeight; }
async function send(text, buttonPayload, label){
  add(label || text, "me");
  busy(true);
  try {
    var r = await fetch(location.pathname.replace(/\\/$/, "") + "/send", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({text:text, buttonPayload:buttonPayload})});
    if (!r.ok) { busy(false); add("The demo is busy. Please try again later.", "bot"); return; }
    var j = await r.json();
    busy(false);
    (j.replies || []).forEach(function(x){ add(x.text, "bot", x.buttons); });
  } catch (e) { busy(false); add("Could not reach the demo server. Check the internet and try again.", "bot"); }
}
function submit(){ var v = input.value.trim(); if (!v || go.disabled) return; input.value = ""; input.style.height = ""; send(v); }
document.getElementById("f").onsubmit = function(e){ e.preventDefault(); submit(); };
input.addEventListener("keydown", function(e){ if (e.key === "Enter" && !e.shiftKey){ e.preventDefault(); submit(); } });
input.addEventListener("input", function(){ input.style.height = ""; input.style.height = Math.min(input.scrollHeight, 120) + "px"; });
</script></body></html>`;
}
