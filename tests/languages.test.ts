import fs from "node:fs";
import os from "node:os";
import { describe, expect, it } from "vitest";
import { bookAppointment } from "../src/booking.js";
import { getOrCreatePatient, getPatient, openDb, recentMessages, setAppointmentStatus, setPatientLanguage, touchInbound } from "../src/db.js";
import { handleEvent } from "../src/handler.js";
import { LANG_CODES, PHRASES, fromLocale, languageFor, messages, scriptLanguage, templateLanguage } from "../src/i18n.js";
import { checkSettings, expectedTemplates } from "../src/preflight.js";
import { runScheduler } from "../src/scheduler.js";
import { localToUtc } from "../src/time.js";
import type { Transcriber } from "../src/voice.js";
import { NOW, exampleClinic, setup, textEvent } from "./helpers.js";
import { browser, start } from "./web.js";

const P = "919811111111";
const at = (date: string, time: string) => localToUtc(date, time, "Asia/Kolkata");
const southern = { languages: ["te", "ta", "kn", "en"] as ("te" | "ta" | "kn" | "en")[] };

describe("finding the patient's language", () => {
  it("reads the script of a message", () => {
    const langs = ["hi", "en", "te", "ta", "kn", "ml", "mr", "bn", "gu"] as const;
    expect(scriptLanguage("రేపు అపాయింట్‌మెంట్ కావాలి", langs)).toBe("te");
    expect(scriptLanguage("நாளை அப்பாயின்ட்மென்ட் வேண்டும்", langs)).toBe("ta");
    expect(scriptLanguage("ನಾಳೆ ಬರಬಹುದೇ?", langs)).toBe("kn");
    expect(scriptLanguage("നാളെ വരാമോ?", langs)).toBe("ml");
    expect(scriptLanguage("কাল আসতে পারি?", langs)).toBe("bn");
    expect(scriptLanguage("કાલે આવી શકું?", langs)).toBe("gu");
    expect(scriptLanguage("कल का appointment चाहिए", langs)).toBe("hi");
    // English letters (English, Hinglish, Telugu typed in English) are left to the receptionist.
    expect(scriptLanguage("kal 10 baje appointment chahiye", langs)).toBeUndefined();
    expect(scriptLanguage("repu appointment kavali", langs)).toBeUndefined();
    expect(scriptLanguage("ok 👍 ర", langs)).toBeUndefined(); // one stray letter is not enough
  });

  it("counts Devanagari as Marathi only where that is likely", () => {
    expect(scriptLanguage("उद्या येऊ शकतो का?", ["mr", "en"])).toBe("mr");
    expect(scriptLanguage("उद्या येऊ शकतो का?", ["hi", "mr"])).toBe("hi");
    expect(scriptLanguage("उद्या येऊ शकतो का?", ["hi", "mr"], "mr")).toBe("mr");
  });

  it("maps speech-to-text codes and picks the clinic's language", () => {
    expect(fromLocale("te-IN")).toBe("te");
    expect(fromLocale("en_IN")).toBe("en");
    expect(fromLocale("pa-IN")).toBeUndefined();
    expect(fromLocale(undefined)).toBeUndefined();
    expect(languageFor(["te", "en"], "te")).toBe("te");
    expect(languageFor(["te", "en"], "ta")).toBe("te"); // not a clinic language: the clinic's first
    expect(languageFor(["hi", "en"], "")).toBe("hi");
  });

  it("uses a template language only when the clinic has templates in it", () => {
    expect(templateLanguage({ language: "en", languages: ["te"] }, "te")).toBe("te");
    expect(templateLanguage({ language: "en", languages: ["te"] }, "ta")).toBe("en");
    expect(templateLanguage({ language: "en_US", languages: [] }, "en")).toBe("en_US");
  });
});

describe("fixed messages", () => {
  it("every language has every message, and buttons fit WhatsApp's 20 characters", () => {
    for (const lang of LANG_CODES) {
      const m = messages(lang);
      const all = [
        m.reminder("Amit", "Smile Dental Clinic", "Thu, 17 Dec, 10:00 AM", false), m.confirmed("Thu, 17 Dec, 10:00 AM"), m.fallback,
        m.followUpNo, m.voiceFailed, m.media("photo"), m.review("Amit", "Smile Dental Clinic", "https://g.page/r/x/review"),
        m.followUp("Amit", "6-month check-up", "Smile Dental Clinic"), m.depositHold(30, "₹100", "https://rzp.io/i/x", "Adjusted in your fee."),
        m.depositReleased("Thu, 17 Dec, 10:00 AM"), m.paidConfirmed("₹100", "Thu, 17 Dec, 10:00 AM"), m.paidTooLate("₹100"),
      ];
      for (const text of all) {
        expect(text, lang).not.toMatch(/undefined|NaN|\[object/);
        expect(text.length, lang).toBeGreaterThan(20);
      }
      for (const [key, title] of Object.entries(PHRASES[lang].buttons)) {
        expect(title.length, `${lang} ${key}`).toBeLessThanOrEqual(20);
      }
    }
  });

  it("puts English below the patient's language, and keeps the links and amounts", () => {
    const te = messages("te");
    expect(te.confirmed("Thu, 17 Dec, 10:00 AM")).toBe("ధన్యవాదాలు! ✅ మీ అపాయింట్‌మెంట్ ఖరారైంది: *Thu, 17 Dec, 10:00 AM*.\nYour appointment is confirmed. See you!");
    const hold = te.depositHold(30, "₹100", "https://rzp.io/i/x", "Adjusted in your fee.");
    expect(hold).toContain("₹100");
    expect(hold.split("\n")[1]).toBe("https://rzp.io/i/x");
    expect(hold).toContain("Adjusted in your fee.");
    expect(messages("en").confirmed("x")).toBe("Your appointment is confirmed. See you!");
    expect(messages("en").depositHold(30, "₹100", "https://rzp.io/i/x", "")).toContain("₹100 advance here to confirm (UPI/card):\nhttps://rzp.io/i/x");
  });

  it("keeps the Hindi (Hinglish) messages a clinic already has", () => {
    expect(messages("hi").confirmed("Thu, 17 Dec, 10:00 AM")).toContain("Dhanyavaad! ✅ Aapka appointment confirm hai");
    expect(messages("hi").reminder("Amit", "Smile Dental Clinic", "x", false)).toContain("Smile Dental Clinic mein aapka appointment kal");
  });
});

describe("the receptionist in regional languages", () => {
  it("saves a Telugu patient's language from their message and tells Claude", async () => {
    const s = setup([{ text: "నమస్కారం! రేపు 10 గంటలకు ఖాళీ ఉంది." }], southern);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "రేపు అపాయింట్‌మెంట్ కావాలి"));
    expect(getPatient(s.db, s.clinic.id, P)?.language).toBe("te");
    const req = s.ai.requests[0];
    const system = JSON.stringify(req.system);
    expect(system).toContain("Telugu, Tamil, Kannada, English");
    expect(system).toContain("Patient's language: Telugu (te)");
    const tool = req.tools!.find((t) => "name" in t && t.name === "set_language") as { input_schema: any };
    expect(tool.input_schema.properties.language.enum).toEqual(["te", "ta", "kn", "en"]);
  });

  it("lets Claude save a language typed in English letters", async () => {
    const s = setup([
      { tools: [{ name: "set_language", input: { language: "ta" } }] },
      { text: "Vanakkam! Naalai 10 mani free-aa irukku." },
    ], southern);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "naalai appointment venum"));
    expect(getPatient(s.db, s.clinic.id, P)?.language).toBe("ta");
  });

  it("has no language tool for a clinic with one language", () => {
    const s = setup([], { languages: ["en"] });
    return handleEvent(s.ctx, textEvent(s.clinic, P, "hello")).then(() => {
      expect(s.ai.requests[0].tools!.some((t) => "name" in t && t.name === "set_language")).toBe(false);
    });
  });

  it("answers a photo in the patient's language, with English below", async () => {
    const s = setup([], southern);
    getOrCreatePatient(s.db, s.clinic.id, P, "Lakshmi");
    setPatientLanguage(s.db, s.clinic.id, P, "kn");
    await handleEvent(s.ctx, textEvent(s.clinic, P, "", { type: "image", text: undefined }));
    const reply = s.sender.items.at(-1)!.text;
    expect(reply).toContain("ಫೋಟೋಗಳು");
    expect(reply).toContain("I can't open photos yet");
  });

  it("takes the language from a voice note", async () => {
    const s = setup([{ text: "ok" }], southern);
    const transcriber: Transcriber = { transcribe: async () => ({ text: "naale appointment beku", language: "kn-IN" }) };
    s.ctx.transcriber = transcriber;
    s.sender.media.set("m1", { data: Buffer.from("x"), mimeType: "audio/ogg" });
    await handleEvent(s.ctx, textEvent(s.clinic, P, "", { type: "audio", text: undefined, mediaId: "m1", mimeType: "audio/ogg" }));
    expect(getPatient(s.db, s.clinic.id, P)?.language).toBe("kn");
  });
});

describe("automatic messages in the patient's language", () => {
  it("reminders use the patient's language, buttons and approved template language", async () => {
    const s = setup([], { ...southern, templates: { ...exampleClinic().templates, languages: ["te"] } });
    for (const [wa, lang, time] of [[P, "te", "10:00"], ["919822222222", "ta", "10:15"]] as const) {
      getOrCreatePatient(s.db, s.clinic.id, wa, "Ravi");
      setPatientLanguage(s.db, s.clinic.id, wa, lang);
      bookAppointment(s.db, s.clinic, wa, { patientName: "Ravi", date: "2026-12-17", time, reason: "" }, NOW);
    }
    touchInbound(s.db, s.clinic.id, P, at("2026-12-16", "18:00")); // window open: free buttons
    await runScheduler(s.ctx, at("2026-12-16", "19:30"));
    const toTelugu = s.sender.items.find((i) => i.to === P)!;
    expect(toTelugu.kind).toBe("buttons");
    expect(toTelugu.text).toContain("రేపు");
    expect(toTelugu.text).toContain("Your appointment at Smile Dental Clinic");
    expect(toTelugu.buttons!.map((b) => b.title)).toEqual(["నిర్ధారించండి ✅", "సమయం మార్చండి"]);
    // Tamil patient, window closed, no Tamil templates: the English template.
    const toTamil = s.sender.items.find((i) => i.to === "919822222222")!;
    expect(toTamil.template).toMatchObject({ name: "appointment_reminder", language: "en" });
    expect(recentMessages(s.db, s.clinic.id, "919822222222").at(-1)!.body).toContain("நாளை");
  });

  it("sends the template in the patient's language when it is approved", async () => {
    const s = setup([], { ...southern, templates: { ...exampleClinic().templates, languages: ["te"] } });
    getOrCreatePatient(s.db, s.clinic.id, P, "Ravi");
    setPatientLanguage(s.db, s.clinic.id, P, "te");
    bookAppointment(s.db, s.clinic, P, { patientName: "Ravi", date: "2026-12-17", time: "10:00", reason: "" }, NOW);
    await runScheduler(s.ctx, at("2026-12-16", "19:30"));
    expect(s.sender.items.at(-1)!.template).toMatchObject({ name: "appointment_reminder", language: "te" });
  });

  it("review requests and the Confirm reply follow the patient's language", async () => {
    const link = "https://g.page/r/CaBcDeFgHiJkEBM/review";
    const s = setup([], { ...southern, reviews: { link, delayHours: 2, sendFromHour: 9, sendUntilHour: 20, repeatAfterDays: 180 } });
    getOrCreatePatient(s.db, s.clinic.id, P, "Meena");
    setPatientLanguage(s.db, s.clinic.id, P, "ta");
    const r = bookAppointment(s.db, s.clinic, P, { patientName: "Meena", date: "2026-12-17", time: "10:00", reason: "" }, NOW);
    if (!r.ok) throw new Error(r.error);
    await handleEvent(s.ctx, textEvent(s.clinic, P, "", { type: "button", text: undefined, buttonPayload: `CONFIRM:${r.appointment.id}` }));
    expect(s.sender.items.at(-1)!.text).toContain("உறுதி செய்யப்பட்டது");
    setAppointmentStatus(s.db, r.appointment.id, "attended");
    touchInbound(s.db, s.clinic.id, P, at("2026-12-17", "12:30"));
    await runScheduler(s.ctx, at("2026-12-17", "13:00"));
    const review = s.sender.items.at(-1)!.text;
    expect(review).toContain("Google-இல்");
    expect(review.endsWith(link)).toBe(true);
  });
});

describe("staff and setup", () => {
  it("staff see the patient's language and can change it", async () => {
    const s = setup([], southern);
    getOrCreatePatient(s.db, s.clinic.id, P, "Ravi");
    setPatientLanguage(s.db, s.clinic.id, P, "te");
    const base = await start(s);
    const k = s.clinic.dashboardKey;
    const page = await browser(base).get(`/dashboard/${s.clinic.id}/chat/${P}?k=${k}`);
    expect(page.html).toContain("Patient writes in Telugu");
    expect(page.html).toContain('<option value="te" selected>Telugu</option>');
    const res = await fetch(`${base}/dashboard/${s.clinic.id}/chat/${P}/language`, {
      method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ k, language: "kn" }).toString(),
    });
    expect(res.status).toBe(303);
    expect(getPatient(s.db, s.clinic.id, P)?.language).toBe("kn");
  });

  it("refuses unknown and repeated language codes in the clinic file", () => {
    expect(() => exampleClinic({ languages: ["xx"] as never })).toThrow();
    expect(() => exampleClinic({ languages: ["te", "te"] as never })).toThrow(/once/);
    expect(() => exampleClinic({ languages: [] as never })).toThrow();
    expect(exampleClinic().languages).toEqual(["hi", "en"]);
  });

  it("preflight checks templates in each extra language and asks for a translation check", () => {
    const env = { publicBaseUrl: "https://x.onrender.com", whatsappToken: "t", whatsappAppSecret: "s", whatsappVerifyToken: "v-long", whatsappApiBase: "https://graph.facebook.com/v21.0", anthropicApiKey: "k", aiModel: "m", demoMode: false };
    const clinic = exampleClinic({ ...southern, templates: { ...exampleClinic().templates, languages: ["te"] } });
    const checks = checkSettings(env, clinic);
    expect(checks.find((c) => c.name === "Languages")).toMatchObject({ level: "warn", detail: expect.stringContaining("Tamil, Kannada") });
    expect(checks.find((c) => c.name === "Translations")).toMatchObject({ level: "warn", detail: expect.stringContaining("Telugu, Tamil, Kannada") });
    const te = expectedTemplates(clinic).filter((t) => t.language === "te").map((t) => t.name);
    expect(te).toEqual(["appointment_reminder", "follow_up_reminder"]);
  });

  it("adds the language column to a database made before languages existed", () => {
    const file = `${os.tmpdir()}/old-lang-${process.pid}-${Date.now()}.db`;
    const old = openDb(file);
    old.exec("DROP TABLE patients; CREATE TABLE patients (id INTEGER PRIMARY KEY, clinic_id TEXT NOT NULL, wa_id TEXT NOT NULL, name TEXT, paused_until INTEGER NOT NULL DEFAULT 0, last_inbound_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, UNIQUE (clinic_id, wa_id))");
    old.prepare("INSERT INTO patients (clinic_id, wa_id, name, created_at) VALUES ('c', ?, 'Amit', 1)").run(P);
    old.close();
    const db = openDb(file);
    expect(getPatient(db, "c", P)).toMatchObject({ name: "Amit", language: "" });
    db.close();
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
  });
});
