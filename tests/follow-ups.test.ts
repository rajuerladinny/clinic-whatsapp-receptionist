import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { bookAppointment } from "../src/booking.js";
import {
  addHandover, followUpsFor, getFollowUp, getOrCreatePatient, insertAppointment, recentMessages, setAppointmentStatus,
  touchInbound,
} from "../src/db.js";
import { chooseRule, dueLabel, planFollowUp } from "../src/followups.js";
import { handleEvent } from "../src/handler.js";
import { checkSettings, expectedTemplates } from "../src/preflight.js";
import { runScheduler } from "../src/scheduler.js";
import { createServer } from "../src/server.js";
import { localToUtc } from "../src/time.js";
import { NOW, exampleClinic, setup, textEvent } from "./helpers.js";

const P = "919811111111";
const at = (date: string, time: string) => localToUtc(date, time, "Asia/Kolkata");

/** A visit on Wed 16 Dec 2026 at 10:00 with this reason, marked Came. */
function came(s: ReturnType<typeof setup>, reason: string, wa = P) {
  getOrCreatePatient(s.db, s.clinic.id, wa, "Amit Kumar");
  const appt = insertAppointment(s.db, {
    clinic_id: s.clinic.id, wa_id: wa, patient_name: "Amit", date: "2026-12-16", time: "10:00",
    start_at: at("2026-12-16", "10:00"), reason,
  }, NOW - 86400_000);
  setAppointmentStatus(s.db, appt.id, "attended");
  return appt;
}
const followUpSends = (s: ReturnType<typeof setup>) =>
  s.sender.items.filter((i) => i.template?.name === "follow_up_reminder" || i.buttons?.some((b) => b.id.startsWith("FOLLOWUP_")));

describe("choosing the follow-up", () => {
  it("picks the first rule whose words are in the reason, else the default", () => {
    const { clinic } = setup();
    expect(chooseRule(clinic, "Root canal, upper right")?.name).toBe("root canal review");
    expect(chooseRule(clinic, "BRACES tightening")?.name).toBe("braces adjustment");
    expect(chooseRule(clinic, "Tooth pain")?.name).toBe("6-month check-up");
    expect(chooseRule({ ...clinic, followUps: { ...clinic.followUps, defaultRule: undefined } }, "Tooth pain")).toBeUndefined();
  });

  it("refuses a clinic file whose default rule does not exist", () => {
    expect(() => exampleClinic({ followUps: { rules: [{ name: "check-up", afterDays: 180, match: [] }], defaultRule: "cleaning", sendHour: 11 } })).toThrow(/defaultRule/);
  });

  it("works out the due date from the visit date and skips staff phones", () => {
    const s = setup();
    const fu = planFollowUp(s.ctx, s.clinic, came(s, "Root canal"), NOW)!;
    expect(fu).toMatchObject({ rule_name: "root canal review", due_date: "2026-12-23", status: "pending" });
    expect(planFollowUp(s.ctx, s.clinic, came(s, "Cleaning", s.clinic.staffPhones[0]), NOW)).toBeUndefined();
    expect(dueLabel("2027-06-14", "2026-12-16")).toBe("Mon 14 Jun 2027");
    expect(dueLabel("2026-12-23", "2026-12-16")).toBe("Wed 23 Dec");
  });

  it("a new visit replaces the patient's older pending follow-up", () => {
    const s = setup();
    const first = planFollowUp(s.ctx, s.clinic, came(s, "Cleaning"), NOW)!;
    const second = planFollowUp(s.ctx, s.clinic, came(s, "Root canal"), NOW)!;
    expect(getFollowUp(s.db, first.id)!.status).toBe("cancelled");
    expect(getFollowUp(s.db, second.id)!.status).toBe("pending");
  });
});

describe("sending follow-ups", () => {
  it("sends one template with Book and Not now buttons on the due day, from the send hour", async () => {
    const s = setup();
    const fu = planFollowUp(s.ctx, s.clinic, came(s, "Root canal"), NOW)!;
    await runScheduler(s.ctx, at("2026-12-22", "12:00"));
    await runScheduler(s.ctx, at("2026-12-23", "10:59"));
    expect(followUpSends(s)).toHaveLength(0);
    await runScheduler(s.ctx, at("2026-12-23", "11:00"));
    expect(followUpSends(s)).toHaveLength(1);
    expect(s.sender.items.at(-1)).toMatchObject({
      kind: "template", to: P,
      template: { name: "follow_up_reminder", params: ["Amit Kumar", "root canal review", "Smile Dental Clinic"], payloads: [`FOLLOWUP_BOOK:${fu.id}`, `FOLLOWUP_NO:${fu.id}`] },
    });
    await runScheduler(s.ctx, at("2026-12-23", "11:05"));
    expect(followUpSends(s)).toHaveLength(1);
    expect(recentMessages(s.db, s.clinic.id, P, 1)[0].body).toContain("root canal review");
  });

  it("uses free buttons when the patient wrote in the last day", async () => {
    const s = setup();
    planFollowUp(s.ctx, s.clinic, came(s, "Root canal"), NOW);
    touchInbound(s.db, s.clinic.id, P, at("2026-12-23", "09:00"));
    await runScheduler(s.ctx, at("2026-12-23", "11:00"));
    expect(followUpSends(s)[0].kind).toBe("buttons");
  });

  it("is skipped when the patient has already booked again", async () => {
    const s = setup();
    const fu = planFollowUp(s.ctx, s.clinic, came(s, "Root canal"), NOW)!;
    const r = bookAppointment(s.db, s.clinic, P, { patientName: "Amit", date: "2026-12-24", time: "10:00", reason: "" }, at("2026-12-20", "10:00"));
    expect(r.ok).toBe(true);
    await runScheduler(s.ctx, at("2026-12-23", "11:00"));
    expect(followUpSends(s)).toHaveLength(0);
    expect(getFollowUp(s.db, fu.id)!.status).toBe("skipped");
  });

  it("waits while staff handle the chat, and gives up after 14 days", async () => {
    const s = setup();
    const fu = planFollowUp(s.ctx, s.clinic, came(s, "Root canal"), NOW)!;
    addHandover(s.db, s.clinic.id, P, "complaint", "Unhappy with the wait");
    await runScheduler(s.ctx, at("2026-12-23", "11:00"));
    expect(getFollowUp(s.db, fu.id)!.status).toBe("pending");
    await runScheduler(s.ctx, at("2027-01-07", "11:00"));
    expect(getFollowUp(s.db, fu.id)!.status).toBe("skipped");
    expect(followUpSends(s)).toHaveLength(0);
  });

  it("does nothing for clinics without rules", async () => {
    const s = setup([], { followUps: { rules: [], sendHour: 11 } });
    expect(planFollowUp(s.ctx, s.clinic, came(s, "Root canal"), NOW)).toBeUndefined();
    expect(expectedTemplates(s.clinic).map((t) => t.name)).not.toContain("follow_up_reminder");
  });
});

describe("patient buttons", () => {
  it("Book a time hands the patient to the receptionist to pick a slot", async () => {
    const s = setup([{ text: "Zaroor! Kal 10:00 AM ya 11:00 AM free hai." }]);
    const fu = planFollowUp(s.ctx, s.clinic, came(s, "Root canal"), NOW)!;
    await handleEvent(s.ctx, textEvent(s.clinic, P, "Book a time", { type: "button", buttonPayload: `FOLLOWUP_BOOK:${fu.id}` }));
    expect(getFollowUp(s.db, fu.id)!.status).toBe("accepted");
    expect(JSON.stringify(s.ai.requests[0].messages)).toContain("book my root canal review");
    expect(s.sender.items.at(-1)!.text).toContain("free hai");
  });

  it("Not now records it and replies politely without the AI", async () => {
    const s = setup();
    const fu = planFollowUp(s.ctx, s.clinic, came(s, "Root canal"), NOW)!;
    await handleEvent(s.ctx, textEvent(s.clinic, P, "Not now", { type: "button", buttonPayload: `FOLLOWUP_NO:${fu.id}` }));
    expect(getFollowUp(s.db, fu.id)!.status).toBe("declined");
    expect(s.ai.requests).toHaveLength(0);
    expect(s.sender.items.at(-1)!.text).toContain("No problem");
  });

  it("another number cannot answer someone else's follow-up", async () => {
    const s = setup([{ text: "ok" }]);
    const fu = planFollowUp(s.ctx, s.clinic, came(s, "Root canal"), NOW)!;
    await handleEvent(s.ctx, textEvent(s.clinic, "919899999999", "Not now", { type: "button", buttonPayload: `FOLLOWUP_NO:${fu.id}` }));
    expect(getFollowUp(s.db, fu.id)!.status).toBe("pending");
  });
});

describe("dashboard", () => {
  const servers: { close(): void }[] = [];
  afterEach(() => servers.splice(0).forEach((x) => x.close()));
  async function start(s: ReturnType<typeof setup>) {
    const server = createServer(s.ctx).listen(0);
    servers.push(server);
    await new Promise((r) => server.once("listening", r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/dashboard/${s.clinic.id}`;
  }
  const post = (url: string, key: string, fields: Record<string, string>) =>
    fetch(url, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ k: key, ...fields }) });

  it("marking Came plans the follow-up; staff can change it, remove it, and undo clears it", async () => {
    const s = setup();
    const base = await start(s);
    getOrCreatePatient(s.db, s.clinic.id, P, "Amit");
    const appt = insertAppointment(s.db, { clinic_id: s.clinic.id, wa_id: P, patient_name: "Amit", date: "2026-12-16", time: "10:00", start_at: at("2026-12-16", "10:00"), reason: "Cleaning" }, NOW);
    const key = s.clinic.dashboardKey;

    await post(`${base}/appointments/${appt.id}/status`, key, { status: "attended", date: "2026-12-16" });
    expect(followUpsFor(s.db, [appt.id]).get(appt.id)).toMatchObject({ rule_name: "6-month check-up", due_date: "2027-06-14", status: "pending" });
    let html = await (await fetch(`${base}?k=${key}&date=2026-12-16`)).text();
    expect(html).toContain("Follow-up: 6-month check-up, Mon 14 Jun 2027");
    expect(html).toContain('<option value="6-month check-up" selected>');

    await post(`${base}/appointments/${appt.id}/follow-up`, key, { rule: "braces adjustment" });
    expect(followUpsFor(s.db, [appt.id]).get(appt.id)).toMatchObject({ rule_name: "braces adjustment", due_date: "2027-01-15" });
    await post(`${base}/appointments/${appt.id}/follow-up`, key, { rule: "made-up rule" });
    expect(followUpsFor(s.db, [appt.id]).get(appt.id)!.rule_name).toBe("braces adjustment");

    await post(`${base}/appointments/${appt.id}/follow-up`, key, { rule: "none" });
    expect(followUpsFor(s.db, [appt.id]).get(appt.id)!.status).toBe("cancelled");
    html = await (await fetch(`${base}?k=${key}&date=2026-12-16`)).text();
    expect(html).toContain("No follow-up");

    await post(`${base}/appointments/${appt.id}/follow-up`, key, { rule: "6-month check-up" });
    await post(`${base}/appointments/${appt.id}/status`, key, { status: "no_show", date: "2026-12-16" });
    expect(followUpsFor(s.db, [appt.id]).get(appt.id)!.status).toBe("cancelled");
  });
});

it("preflight lists the follow-up rules, and warns when there are none", () => {
  const s = setup();
  const env = { publicBaseUrl: "https://x.onrender.com", whatsappToken: "t", whatsappAppSecret: "s", whatsappVerifyToken: "v-long", anthropicApiKey: "k", whatsappApiBase: "", aiModel: "", demoMode: false } as any;
  const find = (c: typeof s.clinic) => checkSettings(env, c).find((x) => x.name === "Follow-up reminders")!;
  expect(find(s.clinic)).toMatchObject({ level: "ok" });
  expect(find(s.clinic).detail).toContain("root canal review after 7 days");
  expect(find({ ...s.clinic, followUps: { rules: [], sendHour: 11 } }).level).toBe("warn");
  expect(expectedTemplates(s.clinic)).toContainEqual({ name: "follow_up_reminder", params: 3, quickReplies: 2 });
});
