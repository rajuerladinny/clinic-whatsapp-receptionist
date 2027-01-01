import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MeteredSender } from "../src/costs.js";
import { config } from "../src/config.js";
import {
  addMessage, appointmentsOn, deletePatientData, getOrCreatePatient, getPatient, openDb, openHandovers,
  recentMessages, resolveHandovers, setPausedUntil, upsertClinic,
} from "../src/db.js";
import { handleEvent, processInbox } from "../src/handler.js";
import { type Lang } from "../src/i18n.js";
import { acceptEvents, recoverInbox } from "../src/inbox.js";
import { alertProblems, queueText, recoverSends, resumeNotifications } from "../src/notifications.js";
import { runScheduler } from "../src/scheduler.js";
import { WhatsAppSendError } from "../src/whatsapp.js";
import { NOW, setup, textEvent } from "./helpers.js";
import { browser, start } from "./web.js";

const P = "919811111111";
const A = "919800000000";
const B = "919800001234";
const book = { tools: [{ name: "book_appointment", input: { patient_name: "Amit", date: "2026-12-17", time: "10:15", reason: "checkup" } }] };

describe("durable inbox", () => {
  it("reopens a file, resumes an acknowledged request once, and discards completed payloads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inbox-"));
    const file = join(dir, "clinic.db");
    const { clinic, ctx, ai, sender } = setup([book, { text: "Booked" }]);
    ctx.db.close();
    ctx.db = openDb(file);
    try {
      upsertClinic(ctx.db, clinic);
      const ev = textEvent(clinic, P, "Book tomorrow");
      acceptEvents(ctx, [ev, ev]);
      ctx.db.close();
      ctx.db = openDb(file);
      recoverInbox(ctx.db, NOW);
      await Promise.all([runScheduler(ctx), handleEvent(ctx, ev)]);
      await handleEvent(ctx, ev);
      expect(appointmentsOn(ctx.db, clinic.id, "2026-12-17")).toHaveLength(1);
      expect(ai.requests).toHaveLength(2);
      expect(sender.items.map(i => i.text)).toEqual(["Booked"]);
      expect(ctx.db.prepare("SELECT state, payload, wa_id FROM inbox").all()).toEqual([{ state: "done", payload: null, wa_id: null }]);
    } finally {
      ctx.db.close();
      rmSync(dir, { recursive: true });
    }
  });

  it("keeps interrupted tool work visible without replaying it and respects old duplicate markers", async () => {
    const { db, ctx, clinic, ai, sender } = setup([book]);
    const ev = textEvent(clinic, P, "Book tomorrow");
    db.prepare("INSERT INTO seen_messages VALUES ('old', ?)").run(NOW);
    acceptEvents(ctx, [ev, { ...ev, id: "old" }]);
    db.exec("UPDATE inbox SET state = 'processing'");
    recoverInbox(db, NOW);
    recoverInbox(db, NOW);
    await handleEvent(ctx, ev);
    await runScheduler(ctx);
    expect(ai.requests).toHaveLength(0);
    expect(openHandovers(db, clinic.id)).toHaveLength(1);
    expect(recentMessages(db, clinic.id, P)[0].body).toContain("Book tomorrow");
    expect(sender.items.filter(i => i.to === A)).toHaveLength(1);
  });

  it("erases queued work while retaining a deduplication marker", async () => {
    const { db, ctx, clinic, sender } = setup();
    const ev = textEvent(clinic, P, "private");
    acceptEvents(ctx, [ev]);
    queueText(db, clinic.id, P, "private reply", NOW);
    expect(deletePatientData(db, clinic.id, P)).toMatchObject({ inbox: 1, notifications: 1 });
    await handleEvent(ctx, ev);
    await runScheduler(ctx);
    expect(sender.items).toHaveLength(0);
    expect(getPatient(db, clinic.id, P)).toBeUndefined();
  });
});

describe("urgent routing", () => {
  const cases: [Lang, string][] = [
    ["en", "I can’t breathe"], ["hi", "सीने में दर्द"], ["te", "ఛాతిలో నొప్పి"], ["ta", "நெஞ்சு வலி"],
    ["kn", "ಎದೆ ನೋವು"], ["ml", "നെഞ്ചുവേദന"], ["mr", "छातीत दुखत आहे"], ["bn", "বুকে ব্যথা"], ["gu", "છાતીમાં દુખાવો"],
  ];
  it.each(cases)("routes %s without depending on the model", async (lang, text) => {
    const { db, ctx, clinic, sender } = setup([], { languages: [lang] });
    const create = vi.fn().mockRejectedValue(new Error("offline"));
    ctx.ai = { messages: { create } };
    const ev = textEvent(clinic, P, text);
    await Promise.all([handleEvent(ctx, ev), handleEvent(ctx, ev)]);
    expect(create).not.toHaveBeenCalled();
    expect(sender.items).toHaveLength(2);
    const body = sender.items.find(i => i.to === P)!.text;
    expect(body).toContain("call 108 now");
    if (lang !== "en") expect(body.split("\n\n")[0]).toMatch(/[^\x00-\x7f]/);
    expect(sender.items.find(i => i.to === A)?.template?.params[1]).toContain("URGENT");
    expect(openHandovers(db, clinic.id)[0].kind).toBe("urgent");
  });

  it("bypasses a hung model in the same chat and blocks its later booking tool", async () => {
    const { ctx, ai, db, clinic, sender } = setup([book]);
    const original = ai.messages.create;
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    ai.messages.create = async params => { await wait; return original(params); };
    const slow = handleEvent(ctx, textEvent(clinic, P, "book"));
    await handleEvent(ctx, textEvent(clinic, P, "chest pain"));
    expect(sender.items.find(i => i.to === P)?.text).toContain("108");
    release();
    await slow;
    expect(appointmentsOn(db, clinic.id, "2026-12-17")).toHaveLength(0);
    expect(sender.items).toHaveLength(2);
  });

  it("respects an existing takeover and routes urgent transcribed speech above the reply cap", async () => {
    const { db, ctx, sender, clinic, ai } = setup([], { voiceNotes: true });
    getOrCreatePatient(db, clinic.id, P);
    const until = NOW + 100 * 3600_000;
    setPausedUntil(db, clinic.id, P, until);
    for (let i = 0; i < config.aiMaxRepliesPerPatientPerHour; i++) addMessage(db, clinic.id, P, "bot", "hello", NOW);
    sender.media.set("voice", { data: Buffer.from("audio"), mimeType: "audio/ogg" });
    ctx.transcriber = { transcribe: async () => ({ text: "heavy bleeding" }) };
    await handleEvent(ctx, textEvent(clinic, P, "", { type: "audio", mediaId: "voice" }));
    expect(ai.requests).toHaveLength(0);
    expect(sender.items.find(i => i.to === P)?.text).toContain("108");
    expect(getPatient(db, clinic.id, P)?.paused_until).toBe(until);
  });

  it("escalates once at the reply limit instead of going silent", async () => {
    const { db, ctx, sender, clinic } = setup();
    for (let i = 0; i < config.aiMaxRepliesPerPatientPerHour; i++) addMessage(db, clinic.id, P, "bot", "hello", NOW);
    await handleEvent(ctx, textEvent(clinic, P, "please help"));
    await handleEvent(ctx, textEvent(clinic, P, "hello?"));
    expect(openHandovers(db, clinic.id)[0].reason).toContain("limit");
    expect(sender.items).toHaveLength(2);
  });
});

describe("notification recovery", () => {
  it("only retries the rejected recipient, stops after three attempts and resolves from the dashboard", async () => {
    const s = setup([], { staffPhones: [A, B] });
    const { db, ctx, clinic, sender } = s;
    const send = sender.sendTemplate.bind(sender);
    const calls = vi.spyOn(sender, "sendTemplate").mockImplementation(async (...args) => {
      if (args[1] === B) throw new WhatsAppSendError(503, "temporary");
      await send(...args);
    });
    await handleEvent(ctx, textEvent(clinic, P, "emergency"));
    const b = browser(await start(s));
    const dashboard = `/dashboard/${clinic.id}`;
    const key = `?k=${clinic.dashboardKey}`;
    const html = (await b.get(dashboard + key)).html;
    expect(html).toContain("Staff alert failed");
    expect(html).toContain("ending 1234");
    expect(html).toContain("Retry scheduled");
    for (let i = 1; i <= 4; i++) await runScheduler(ctx, NOW + i * 60_000);
    expect(calls.mock.calls.map(args => args[1])).toEqual([A, B, B, B]);
    expect(alertProblems(db, clinic.id)).toMatchObject([{ staff: B, state: "failed", attempts: 3 }]);
    await b.get(dashboard + "/chat/" + P + key);
    await b.post(dashboard + "/chat/" + P + "/resolve" + key, {});
    expect((await b.get(dashboard + key)).html).not.toContain("Staff alert failed");
    expect(openHandovers(db, clinic.id)).toHaveLength(0);
  });

  it("cancels queued retries after resolution and flags patient send failures independently", async () => {
    const { ctx, db, clinic, sender } = setup();
    vi.spyOn(sender, "sendText").mockRejectedValue(new Error("timeout"));
    const alerts = vi.spyOn(sender, "sendTemplate").mockRejectedValue(new WhatsAppSendError(429, "busy"));
    await handleEvent(ctx, textEvent(clinic, P, "emergency"));
    expect(openHandovers(db, clinic.id).map(h => h.kind)).toEqual(["urgent", "unanswered"]);
    resolveHandovers(db, clinic.id, P);
    await runScheduler(ctx, NOW + 60_000);
    expect(alerts).toHaveBeenCalledTimes(1);
  });

  it("matches a late delivery failure to the exact staff alert and ignores duplicate callbacks", async () => {
    const { ctx, db, clinic, sender } = setup();
    ctx.sender = { ...sender, sendText: sender.sendText.bind(sender), sendButtons: sender.sendButtons.bind(sender),
      sendAuthCode: sender.sendAuthCode.bind(sender), sendTemplate: async () => "wamid.alert" };
    await handleEvent(ctx, textEvent(clinic, P, "emergency"));
    const receipt = { kind: "failed" as const, id: "failed:wamid.alert", phoneNumberId: clinic.phoneNumberId,
      to: A, timestamp: NOW, code: "123", title: "rejected" };
    acceptEvents(ctx, [receipt, receipt]);
    await processInbox(ctx);
    expect(alertProblems(db, clinic.id)).toMatchObject([{ staff: A, state: "failed" }]);
    expect(openHandovers(db, clinic.id)).toHaveLength(1);
    expect(getPatient(db, clinic.id, A)).toBeUndefined();
  });

  it("retains an early failed receipt even if WhatsApp returns the alert ID later", async () => {
    const { ctx, db, clinic, sender } = setup();
    ctx.sender = new MeteredSender({
      sendText: sender.sendText.bind(sender), sendButtons: sender.sendButtons.bind(sender), sendAuthCode: sender.sendAuthCode.bind(sender),
      sendTemplate: async () => {
        await handleEvent(ctx, { kind: "failed", id: "failed:wamid.early", phoneNumberId: clinic.phoneNumberId,
          to: A, timestamp: NOW, code: "123", title: "rejected" });
        return "wamid.early";
      },
    }, db);
    await handleEvent(ctx, textEvent(clinic, P, "emergency"));
    expect(alertProblems(db, clinic.id)).toMatchObject([{ staff: A, state: "failed" }]);
  });

  it("resumes urgent routing before dispatch and never resends an uncertain staff alert", async () => {
    const { db, ctx, clinic, sender } = setup();
    const ev = textEvent(clinic, P, "not breathing");
    acceptEvents(ctx, [ev]);
    db.exec("UPDATE inbox SET state = 'processing'");
    recoverInbox(db, NOW);
    await runScheduler(ctx);
    db.exec("UPDATE notifications SET state = 'sending' WHERE staff IS NOT NULL");
    recoverSends(db, NOW);
    await handleEvent(ctx, ev);
    await runScheduler(ctx);
    expect(sender.items.filter(i => i.to === A)).toHaveLength(1);
    expect(alertProblems(db, clinic.id)).toMatchObject([{ staff: A, state: "failed" }]);
  });

  it("holds interrupted or stale replies for staff and resumes only fresh, unsent work", async () => {
    const { db, ctx, clinic, sender } = setup();
    getOrCreatePatient(db, clinic.id, P);
    queueText(db, clinic.id, P, "uncertain", NOW);
    db.exec("UPDATE notifications SET state = 'sending'");
    queueText(db, clinic.id, P, "expired", NOW - 360_000);
    queueText(db, clinic.id, P, "send once", NOW);
    recoverSends(db, NOW);
    await Promise.all([resumeNotifications(ctx, NOW), resumeNotifications(ctx, NOW)]);
    expect(sender.items.map(i => i.text)).toEqual(["send once"]);
    expect(openHandovers(db, clinic.id)).toHaveLength(2);
  });
});
