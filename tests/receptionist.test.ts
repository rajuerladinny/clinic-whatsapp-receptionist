import { describe, expect, it } from "vitest";
import { historyToMessages } from "../src/ai.js";
import { appointmentsOn, getPatient, openHandovers, recentMessages } from "../src/db.js";
import { handleEvent } from "../src/handler.js";
import { NOW, setup, textEvent } from "./helpers.js";

const P = "919811111111";

describe("conversation flow", () => {
  it("answers a question with Claude and stores the chat", async () => {
    const { ctx, clinic, sender, ai, db } = setup([{ text: "Namaste! Clinic 10 baje khulta hai." }]);
    await handleEvent(ctx, textEvent(clinic, P, "timing kya hai?"));
    expect(sender.items.map((i) => i.text)).toEqual(["Namaste! Clinic 10 baje khulta hai."]);
    expect(recentMessages(db, clinic.id, P).map((m) => m.sender)).toEqual(["patient", "bot"]);
    const req = ai.requests[0];
    expect(req.model).toBe("claude-haiku-5-5");
    expect(JSON.stringify(req.system)).toContain("Smile Dental Clinic");
    expect(JSON.stringify(req.system)).toContain("2026-12-16");
  });

  it("books through tools in one patient turn", async () => {
    const { ctx, clinic, sender, db } = setup([
      { tools: [{ name: "check_available_slots", input: { date: "2026-12-17" } }] },
      { tools: [{ name: "book_appointment", input: { patient_name: "Amit", date: "2026-12-17", time: "10:15", reason: "checkup" } }] },
      { text: "Ho gaya! Amit, kal 10:15 AM." },
    ]);
    await handleEvent(ctx, textEvent(clinic, P, "Amit ke liye kal 10:15 book kar do"));
    const appts = appointmentsOn(db, clinic.id, "2026-12-17");
    expect(appts).toHaveLength(1);
    expect(appts[0]).toMatchObject({ patient_name: "Amit", time: "10:15", wa_id: P });
    expect(sender.items.at(-1)!.text).toBe("Ho gaya! Amit, kal 10:15 AM.");
  });

  it("feeds tool results back to Claude", async () => {
    const { ctx, clinic, ai } = setup([
      { tools: [{ name: "check_available_slots", input: { date: "2026-12-20" } }] },
      { text: "Sunday band hai." },
    ]);
    await handleEvent(ctx, textEvent(clinic, P, "sunday?"));
    const second = ai.requests[1].messages.at(-1)!;
    expect(JSON.stringify(second.content)).toContain("closed");
  });

  it("hands over to staff, alerts them and pauses the bot when the patient asks for a person", async () => {
    const { ctx, clinic, sender, db } = setup([
      { tools: [{ name: "handover_to_staff", input: { kind: "patient_request", reason: "Wants to talk to doctor" } }] },
      { text: "Doctor ki team aapko jaldi call karegi." },
    ]);
    await handleEvent(ctx, textEvent(clinic, P, "doctor se baat karni hai"));
    expect(openHandovers(db, clinic.id)).toHaveLength(1);
    const alert = sender.items.find((i) => i.kind === "template");
    expect(alert).toMatchObject({ to: "919800000000", template: { name: "staff_alert" } });
    expect(getPatient(db, clinic.id, P)!.paused_until).toBeGreaterThan(NOW);

    // While paused, the bot stays quiet.
    const before = sender.items.length;
    await handleEvent(ctx, textEvent(clinic, P, "hello?"));
    expect(sender.items.length).toBe(before);
  });

  it("goes quiet when staff reply from the WhatsApp Business app", async () => {
    const { ctx, clinic, sender, db } = setup([{ text: "should not be sent" }]);
    await handleEvent(ctx, { kind: "echo", phoneNumberId: clinic.phoneNumberId, to: P, id: "echo1", timestamp: NOW, text: "Main Dr. Priya ki assistant hoon" });
    await handleEvent(ctx, textEvent(clinic, P, "ok thanks"));
    expect(sender.items).toHaveLength(0);
    expect(recentMessages(db, clinic.id, P).map((m) => m.sender)).toEqual(["staff", "patient"]);
  });

  it("asks for text and alerts staff on a voice note", async () => {
    const { ctx, clinic, sender, db } = setup();
    await handleEvent(ctx, textEvent(clinic, P, "", { type: "audio", text: undefined }));
    expect(sender.items.some((i) => i.kind === "text" && i.text.includes("voice note"))).toBe(true);
    expect(openHandovers(db, clinic.id)[0].reason).toContain("voice note");
  });

  it("ignores duplicate deliveries of the same message", async () => {
    const { ctx, clinic, sender } = setup([{ text: "one" }, { text: "two" }]);
    const ev = textEvent(clinic, P, "hi");
    await handleEvent(ctx, ev);
    await handleEvent(ctx, ev);
    expect(sender.items).toHaveLength(1);
  });

  it("falls back politely and alerts staff if the AI fails", async () => {
    const { ctx, clinic, sender, db } = setup();
    ctx.ai = { messages: { create: async () => { throw new Error("down"); } } };
    await handleEvent(ctx, textEvent(clinic, P, "hi"));
    expect(sender.items.find((i) => i.kind === "text")!.text).toContain("Doctor ki team");
    expect(openHandovers(db, clinic.id)).toHaveLength(1);
  });

  it("maps staff and bot messages to assistant turns and merges repeats", () => {
    const rows = [
      { sender: "bot", body: "a" }, { sender: "patient", body: "b" }, { sender: "patient", body: "c" },
      { sender: "staff", body: "d" }, { sender: "patient", body: "e" },
    ].map((r, i) => ({ id: i, clinic_id: "x", wa_id: "y", created_at: i, ...r })) as any;
    expect(historyToMessages(rows)).toEqual([
      { role: "user", content: "b\nc" },
      { role: "assistant", content: "[Clinic staff replied] d" },
      { role: "user", content: "e" },
    ]);
  });
});
