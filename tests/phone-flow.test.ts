// Simulated phones exercise routing and storage. They never write rehearsal evidence.
import { describe, expect, it } from "vitest";
import { addStaff, setPassword, startSession } from "../src/auth.js";
import { appointmentsOn, getAppointment, openHandovers } from "../src/db.js";
import { handleEvent } from "../src/handler.js";
import { LANG_CODES, messages } from "../src/i18n.js";
import { runScheduler } from "../src/scheduler.js";
import { localToUtc } from "../src/time.js";
import { NOW, exampleClinic, setup, textEvent } from "./helpers.js";
import { browser, start } from "./web.js";

const A = "919811111111";
const B = "919822222222";
const date = "2026-12-18";
const book = (patient_name: string) => ({
  tools: [{ name: "book_appointment", input: { patient_name, date, time: "10:00", reason: "checkup" } }],
});
const cancel = { tools: [{ name: "cancel_appointment", input: { appointment_id: 1 } }] };

describe("offline phone journey", () => {
  it.each(LANG_CODES)("moves, reminds, confirms and cancels the correct visit in %s", async lang => {
    const { db, clinic, ctx, sender, setNow } = setup([
      book("Amit"), { text: "Booked" },
      { tools: [{ name: "reschedule_appointment", input: { appointment_id: 1, date, time: "11:15" } }] },
      { text: "Moved" }, cancel, { text: "No such visit" }, cancel, { text: "Cancelled" },
    ], { languages: [lang], templates: { ...exampleClinic().templates, languages: [lang] } });
    await handleEvent(ctx, textEvent(clinic, A, "Book"));
    await handleEvent(ctx, textEvent(clinic, A, "Later the same day"));
    expect(appointmentsOn(db, clinic.id, date)).toMatchObject([{ id: 1, wa_id: A, time: "11:15", schedule_version: 1 }]);

    // Advance the clock by 32 hours without another inbound message.
    const evening = localToUtc("2026-12-17", "19:00", clinic.timezone);
    setNow(evening);
    await runScheduler(ctx);
    const reminder = sender.items.find(i => i.template?.name === clinic.templates.reminder)!;
    expect(reminder).toMatchObject({ to: A, template: { language: lang, payloads: ["CONFIRM:1:1", "RESCHEDULE:1:1"] } });
    await handleEvent(ctx, textEvent(clinic, A, "Confirm", { timestamp: evening, type: "button", buttonPayload: reminder.template!.payloads[0] }));
    expect(getAppointment(db, 1)?.status).toBe("confirmed");
    expect(sender.items.at(-1)?.text).toBe(messages(lang).confirmed(reminder.template!.params[2]));
    await handleEvent(ctx, textEvent(clinic, B, "Cancel visit 1", { timestamp: evening }));
    expect(getAppointment(db, 1)?.status).toBe("confirmed");
    await handleEvent(ctx, textEvent(clinic, A, "Cancel", { timestamp: evening }));
    expect(getAppointment(db, 1)?.status).toBe("cancelled");
    expect(sender.items.filter(i => i.to === B).map(i => i.text)).toEqual(["No such visit"]);
    expect(db.prepare("SELECT * FROM rehearsal_attempts").all()).toHaveLength(0);
  });

  it("lets only one of two competing phones take the last place", async () => {
    const { db, clinic, ctx, ai } = setup([book("Amit"), book("Meera"), { text: "A" }, { text: "B" }]);
    await Promise.all([A, B].map(phone => handleEvent(ctx, textEvent(clinic, phone, "Book the last place"))));
    expect(appointmentsOn(db, clinic.id, date)).toHaveLength(1);
    const outcomes = ai.requests.slice(2).map(req => {
      const content = req.messages.at(-1)?.content;
      const tool = Array.isArray(content) && content[0];
      if (!tool || tool.type !== "tool_result" || typeof tool.content !== "string") throw new Error("Missing booking result");
      return JSON.parse(tool.content).booked;
    });
    expect(outcomes.sort()).toEqual([false, true]);
  });

  it("shows the conversation to staff, delivers the staff reply and resumes only after handback", async () => {
    const s = setup([
      { text: "Hello" }, { text: "Consultation Rs 300" },
      { tools: [{ name: "handover_to_staff", input: { kind: "patient_request", reason: "Speak to reception" } }] },
      { text: "Staff alerted" }, { text: "Back online" },
    ]);
    const { db, ctx, clinic, sender } = s;
    const staff = addStaff(db, clinic.id, { role: "staff", name: "Reception", phone: "9800011111" });
    if (!staff.ok) throw new Error(staff.error);
    setPassword(db, staff.user, "Test-pass-42");
    const b = browser(await start(s));
    b.jar.set("staff_session", startSession(db, staff.user, NOW).token);
    const chat = `/dashboard/${clinic.id}/chat/${A}`;
    const say = (body: string) => handleEvent(ctx, textEvent(clinic, A, body));
    await say("Hi");
    await say("Fees?");
    expect((await b.get(chat)).html).toContain("Consultation Rs 300");
    await say("Speak to a person");
    expect(openHandovers(db, clinic.id)).toHaveLength(1);
    expect(sender.items.find(i => i.to === clinic.staffPhones[0])?.template?.name).toBe(clinic.templates.staffAlert);
    await b.post(chat + "/takeover", {});
    await b.post(chat + "/reply", { text: "Reception here" });
    await say("Thanks");
    expect(sender.items.at(-1)).toMatchObject({ to: A, text: "Reception here" });
    await b.post(chat + "/release", {});
    expect(openHandovers(db, clinic.id)).toHaveLength(0);
    await say("Hello again");
    expect(sender.items.at(-1)).toMatchObject({ to: A, text: "Back online" });
  });
});
