import { afterEach, describe, expect, it } from "vitest";
import { addStaff } from "../src/auth.js";
import { config } from "../src/config.js";
import { MeteredSender, RATES, audioSeconds, costSummary, inr, recordUsage, templateCategory } from "../src/costs.js";
import { insertAppointment, upsertClinic } from "../src/db.js";
import { handleEvent } from "../src/handler.js";
import type { Transcriber } from "../src/voice.js";
import { OutboxSender } from "../src/whatsapp.js";
import { NOW, exampleClinic, setup, textEvent } from "./helpers.js";
import { browser, start } from "./web.js";

const P = "919811111111";
const DAY = 24 * 3600_000;
const usageOf = (s: ReturnType<typeof setup>) =>
  Object.fromEntries((s.db.prepare("SELECT kind, SUM(amount) AS n FROM usage GROUP BY kind").all() as { kind: string; n: number }[]).map((r) => [r.kind, r.n]));

/** A minimal Ogg Opus file: an OpusHead page, then a last page whose granule position is `samples`. */
function oggOpus(samples: number): Buffer {
  const page = (granule: bigint, body: string) => {
    const head = Buffer.alloc(27);
    head.write("OggS", 0);
    head.writeBigUInt64LE(granule, 6);
    return Buffer.concat([head, Buffer.from(body)]);
  };
  return Buffer.concat([page(0n, "OpusHead...."), page(BigInt(samples), "audio")]);
}

const savedOperators = [...config.operatorPhones];
afterEach(() => { config.operatorPhones.splice(0, config.operatorPhones.length, ...savedOperators); });

describe("counting usage", () => {
  it("counts the tokens of every AI call", async () => {
    const s = setup([{ text: "Namaste! How can I help?" }]);
    const create = s.ai.messages.create;
    s.ai.messages.create = async (p) => ({
      ...(await create(p)),
      usage: { input_tokens: 120, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 3000 } as any,
    });
    await handleEvent(s.ctx, textEvent(s.clinic, P, "Hello"));
    expect(usageOf(s)).toMatchObject({ ai_calls: 1, ai_input: 120, ai_output: 40, ai_cache_read: 3000 });
    expect(usageOf(s).ai_cache_write).toBeUndefined();
  });

  it("counts WhatsApp messages by what Meta charges for them, only once they are sent", async () => {
    const s = setup();
    const sender = new MeteredSender(s.sender, s.db, () => NOW);
    const c = s.clinic;
    await sender.sendText(c, P, "hi");
    await sender.sendButtons(c, P, "ok?", [{ id: "a", title: "Yes" }]);
    await sender.sendTemplate(c, P, c.templates.reminder, ["x"]);
    await sender.sendTemplate(c, P, c.templates.staffAlert, ["x"]);
    await sender.sendTemplate(c, P, c.templates.reviewRequest, ["x"]);
    await sender.sendAuthCode(c, P, c.templates.loginCode, "123456");
    expect(usageOf(s)).toEqual({ wa_free: 2, wa_utility: 2, wa_marketing: 1, wa_authentication: 1 });
    expect(s.sender.items).toHaveLength(6);

    const failing = new MeteredSender({ ...s.sender, sendTemplate: async () => { throw new Error("rejected"); } } as unknown as OutboxSender, s.db);
    await expect(failing.sendTemplate(c, P, c.templates.reminder, ["x"])).rejects.toThrow("rejected");
    expect(usageOf(s).wa_utility).toBe(2);
  });

  it("keeps the real sender's media download", async () => {
    const s = setup();
    s.sender.media.set("m1", { data: Buffer.from("x"), mimeType: "audio/ogg" });
    expect((await new MeteredSender(s.sender, s.db).downloadMedia!(s.clinic, "m1")).mimeType).toBe("audio/ogg");
  });

  it("classes templates the way Meta prices them", () => {
    const c = exampleClinic();
    expect(templateCategory(c, c.templates.loginCode)).toBe("authentication");
    expect(templateCategory(c, c.templates.reviewRequest)).toBe("marketing");
    expect(templateCategory(c, c.templates.followUp)).toBe("utility");
  });

  it("measures voice notes from the Ogg file, and estimates other audio from its size", () => {
    expect(audioSeconds(oggOpus(48_000 * 12))).toBe(12);
    expect(audioSeconds(Buffer.alloc(20_000))).toBe(10);
  });

  it("counts transcribed voice notes and their length", async () => {
    const s = setup([{ text: "Zaroor!" }]);
    s.ctx.transcriber = { transcribe: async () => ({ text: "kal appointment chahiye" }) } satisfies Transcriber;
    s.sender.media.set("v1", { data: oggOpus(48_000 * 9), mimeType: "audio/ogg" });
    await handleEvent(s.ctx, textEvent(s.clinic, P, "", { type: "audio", text: undefined, mediaId: "v1", mimeType: "audio/ogg" }));
    expect(usageOf(s)).toMatchObject({ voice_notes: 1, voice_seconds: 9 });
  });
});

describe("turning usage into rupees", () => {
  it("prices each part and splits the server between clinics", () => {
    const s = setup();
    const at = NOW;
    recordUsage(s.db, s.clinic.id, "ai_input", 1_000_000, at);
    recordUsage(s.db, s.clinic.id, "ai_output", 1_000_000, at);
    recordUsage(s.db, s.clinic.id, "ai_cache_read", 1_000_000, at);
    recordUsage(s.db, s.clinic.id, "wa_utility", 100, at);
    recordUsage(s.db, s.clinic.id, "wa_marketing", 10, at);
    recordUsage(s.db, s.clinic.id, "voice_seconds", 3600, at);
    recordUsage(s.db, "other-clinic", "wa_utility", 999, at); // another clinic's usage is not counted
    upsertClinic(s.db, exampleClinic({ id: "second", phoneNumberId: "999000" }));
    insertAppointment(s.db, { clinic_id: s.clinic.id, wa_id: P, patient_name: "Ravi", date: "2026-12-17", time: "10:00", start_at: NOW + DAY, reason: "", doctor_id: "" }, NOW);

    const c = costSummary(s.db, s.clinic.id, NOW - DAY, NOW + DAY, 1);
    const line = (label: string) => c.lines.find((l) => l.label === label)!.inr;
    const fx = config.usdToInr;
    expect(line("AI replies")).toBeCloseTo((0.10 + 0.50 + 0.01) * fx, 6);
    expect(line("Reminders and alerts")).toBeCloseTo(100 * 0.115, 6);
    expect(line("Review requests")).toBeCloseTo(10 * 0.8631, 6);
    expect(line("GST on WhatsApp")).toBeCloseTo((11.5 + 8.631) * 0.18, 6);
    expect(line("Voice notes")).toBeCloseTo(30, 6);
    expect(line("Server")).toBeCloseTo(RATES.serverUsdPerMonth * fx / 2, 6);
    expect(c.total).toBeCloseTo(c.lines.reduce((t, l) => t + l.inr, 0), 6);
    expect(c.bookings).toBe(1);
    expect(c.perBooking).toBeCloseTo(c.total, 6);
    expect(costSummary(s.db, s.clinic.id, NOW + DAY, NOW + 2 * DAY, 0).total).toBe(0);
  });

  it("writes rupees the Indian way", () => {
    expect(inr(1.5)).toBe("₹1.50");
    expect(inr(123456.7)).toBe("₹1,23,457");
  });
});

describe("the Costs page", () => {
  async function signedIn(s: ReturnType<typeof setup>, phone: string) {
    const base = await start(s);
    const r = addStaff(s.db, s.clinic.id, { phone, name: "Owner", role: "owner" });
    if (!r.ok) throw new Error(r.error);
    const b = browser(base);
    await b.get(`/dashboard/${s.clinic.id}/setup/${r.setupToken}`);
    await b.post(`/dashboard/${s.clinic.id}/setup/${r.setupToken}`, { password: "Neem-tree-42", confirm: "Neem-tree-42" }, false);
    return b;
  }

  it("shows the operator this month's costs", async () => {
    config.operatorPhones.push("919800011111");
    const s = setup();
    recordUsage(s.db, s.clinic.id, "wa_utility", 40, NOW - 3600_000);
    const b = await signedIn(s, "98000 11111");
    expect((await b.get(`/dashboard/${s.clinic.id}`)).html).toContain(">Costs</a>");
    const p = await b.get(`/dashboard/${s.clinic.id}/costs`);
    expect(p.status).toBe(200);
    expect(p.html).toContain("December 2026");
    expect(p.html).toContain("40 utility templates");
    expect(p.html).toContain("This month so far");
    expect(p.html).toContain("Whole month, at this pace");

    const nov = await b.get(`/dashboard/${s.clinic.id}/costs?month=2026-11`);
    expect(nov.html).toContain("November 2026");
    expect(nov.html).toContain("0 utility templates");
    expect(nov.html).not.toContain("Whole month, at this pace");
    // A future month falls back to this one.
    expect((await b.get(`/dashboard/${s.clinic.id}/costs?month=2027-05`)).html).toContain("December 2026");
  });

  it("is hidden from clinic staff, owners included", async () => {
    config.operatorPhones.push("919800099999");
    const s = setup();
    const b = await signedIn(s, "98000 11111");
    expect((await b.get(`/dashboard/${s.clinic.id}`)).html).not.toContain(">Costs</a>");
    const p = await b.get(`/dashboard/${s.clinic.id}/costs`);
    expect(p.status).toBe(404);
    expect(p.html).not.toContain("Where it goes");
  });

  it("is hidden on the shared clinic link", async () => {
    const s = setup();
    const base = await start(s);
    const p = await fetch(`${base}/dashboard/${s.clinic.id}/costs?k=${s.clinic.dashboardKey}`);
    expect(p.status).toBe(404);
  });
});
