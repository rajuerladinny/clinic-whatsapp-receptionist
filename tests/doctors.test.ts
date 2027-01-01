import fs from "node:fs";
import os from "node:os";
import { describe, expect, it } from "vitest";
import { toolsFor } from "../src/ai.js";
import { availableSlots, bookAppointment, rescheduleAppointment } from "../src/booking.js";
import { ClinicProfile } from "../src/clinic.js";
import { appointmentsOn, insertAppointment, openDb } from "../src/db.js";
import { doctorsOf, findDoctor } from "../src/doctors.js";
import { handleEvent } from "../src/handler.js";
import { checkSettings } from "../src/preflight.js";
import { runScheduler } from "../src/scheduler.js";
import { NOW, exampleClinic, setup, textEvent } from "./helpers.js";
import { browser, start } from "./web.js";

const P = "919811111111";

/** Dr Priya keeps the clinic's hours; Dr Arjun (braces) comes Tuesday and Thursday evenings, 20-minute slots. */
const doctors = [
  { id: "priya", name: "Dr. Priya Sharma", speciality: "Dentist" },
  {
    id: "arjun", name: "Dr. Arjun Rao", speciality: "Orthodontist (braces)", slotMinutes: 20, daysOff: ["2026-12-22"],
    hours: { mon: [], tue: [["17:00", "19:00"]], wed: [], thu: [["17:00", "19:00"]], fri: [], sat: [], sun: [] },
  },
] as unknown as ClinicProfile["doctors"];

describe("doctor settings", () => {
  it("a clinic without doctors has one calendar from its own hours", () => {
    const clinic = exampleClinic();
    expect(doctorsOf(clinic)).toEqual([expect.objectContaining({ id: "", name: clinic.doctorName, slotMinutes: 15 })]);
    expect(findDoctor(clinic, "anything")?.id).toBe("");
  });

  it("doctors take the clinic's settings unless they have their own", () => {
    const clinic = exampleClinic({ doctors });
    const [priya, arjun] = doctorsOf(clinic);
    expect(priya).toMatchObject({ hours: clinic.hours, slotMinutes: 15, closedDays: clinic.holidays });
    expect(arjun).toMatchObject({ slotMinutes: 20, closedDays: [...clinic.holidays, "2026-12-22"] });
    expect(findDoctor(clinic, "")?.id).toBe("priya"); // old appointments belong to the first doctor
    expect(findDoctor(clinic, "nobody")).toBeUndefined();
  });

  it("refuses one doctor, repeated ids and bad ids", () => {
    expect(() => exampleClinic({ doctors: [doctors[0]] })).toThrow(/two or more/);
    expect(() => exampleClinic({ doctors: [doctors[0], doctors[0]] })).toThrow(/different/);
    expect(() => exampleClinic({ doctors: [{ ...doctors[0], id: "Dr Priya" }, doctors[1]] })).toThrow();
  });

  it("adds the doctor column to a database made before doctors existed", () => {
    const file = `${os.tmpdir()}/old-${process.pid}-${Date.now()}.db`;
    const old = openDb(file);
    old.exec("DROP TABLE appointments; CREATE TABLE appointments (id INTEGER PRIMARY KEY, clinic_id TEXT NOT NULL, wa_id TEXT NOT NULL, patient_name TEXT NOT NULL, date TEXT NOT NULL, time TEXT NOT NULL, start_at INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'booked', evening_reminder_sent INTEGER NOT NULL DEFAULT 0, short_reminder_sent INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)");
    old.prepare("INSERT INTO appointments (clinic_id, wa_id, patient_name, date, time, start_at, created_at) VALUES ('c', ?, 'Amit', '2026-12-17', '10:00', 1, 1)").run(P);
    old.exec("UPDATE appointments SET evening_reminder_sent = 1");
    old.close();
    const db = openDb(file);
    expect(appointmentsOn(db, "c", "2026-12-17")[0]).toMatchObject({ patient_name: "Amit", doctor_id: "",
      schedule_version: 0, evening_reminder_failures: 0, short_reminder_failures: 0,
      evening_reminder_sent: 1, evening_reminder_state: "legacy", short_reminder_state: "pending",
    });
    db.close();
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
  });
});

describe("one calendar per doctor", () => {
  it("each doctor has their own hours, slot length and leave", () => {
    const { db, clinic } = setup([], { doctors });
    const priya = availableSlots(db, clinic, "2026-12-17", NOW, "priya");
    const arjun = availableSlots(db, clinic, "2026-12-17", NOW, "arjun");
    expect(priya).toMatchObject({ open: true, doctor: "Dr. Priya Sharma" });
    expect(arjun).toEqual({ open: true, date: "2026-12-17", doctor: "Dr. Arjun Rao", slots: ["17:00", "17:20", "17:40", "18:00", "18:20", "18:40"] });
    expect(availableSlots(db, clinic, "2026-12-18", NOW, "arjun")).toMatchObject({ open: false, reason: expect.stringContaining("does not see patients") });
    expect(availableSlots(db, clinic, "2026-12-22", NOW, "arjun")).toMatchObject({ open: false, reason: expect.stringContaining("on leave") });
    expect(availableSlots(db, clinic, "2026-12-22", NOW, "priya").open).toBe(true);
    expect(availableSlots(db, clinic, "2026-12-25", NOW, "priya")).toMatchObject({ open: false, reason: expect.stringContaining("holiday") });
  });

  it("asks which doctor when none or an unknown one is given", () => {
    const { db, clinic } = setup([], { doctors });
    expect(availableSlots(db, clinic, "2026-12-17", NOW)).toMatchObject({ open: false, reason: expect.stringContaining("priya (Dr. Priya Sharma), arjun (Dr. Arjun Rao)") });
    expect(bookAppointment(db, clinic, P, { patientName: "Amit", date: "2026-12-17", time: "17:00", reason: "", doctorId: "nobody" }, NOW))
      .toMatchObject({ ok: false, error: expect.stringContaining("Unknown doctor") });
  });

  it("the same time can be booked with two doctors, but not twice with one", () => {
    const { db, clinic } = setup([], { doctors });
    const a = bookAppointment(db, clinic, P, { patientName: "Amit", date: "2026-12-17", time: "17:00", reason: "", doctorId: "priya" }, NOW);
    const b = bookAppointment(db, clinic, "919822222222", { patientName: "Neha", date: "2026-12-17", time: "17:00", reason: "braces", doctorId: "arjun" }, NOW);
    expect(a).toMatchObject({ ok: true, appointment: { doctor_id: "priya" } });
    expect(b).toMatchObject({ ok: true, appointment: { doctor_id: "arjun" } });
    expect(bookAppointment(db, clinic, "919833333333", { patientName: "Ravi", date: "2026-12-17", time: "17:00", reason: "", doctorId: "arjun" }, NOW).ok).toBe(false);
    // One patient may see both doctors on the same day.
    expect(bookAppointment(db, clinic, P, { patientName: "Amit", date: "2026-12-17", time: "17:40", reason: "braces", doctorId: "arjun" }, NOW).ok).toBe(true);
  });

  it("appointments from before doctors were added stay in the first doctor's calendar", () => {
    const { db, clinic } = setup([], { doctors });
    insertAppointment(db, { clinic_id: clinic.id, wa_id: P, patient_name: "Amit", date: "2026-12-17", time: "10:00", start_at: NOW + 86_400_000, reason: "" }, NOW);
    const priya = availableSlots(db, clinic, "2026-12-17", NOW, "priya");
    expect(priya.open && priya.slots.includes("10:00")).toBe(false);
  });

  it("keeps the original doctor by default and validates requested doctor changes", () => {
    const { db, clinic } = setup([], { doctors });
    expect(toolsFor(clinic).find(t => t.name === "reschedule_appointment")!.input_schema.required).toContain("doctor_id");
    const date = "2026-12-17";
    const a = bookAppointment(db, clinic, P, { patientName: "Amit", date, time: "17:00", reason: "", doctorId: "arjun" }, NOW);
    if (!a.ok) throw new Error(a.error);
    const move = (time: string, doctorId?: string) => rescheduleAppointment(db, clinic, P, a.appointment.id, { date, time, doctorId }, NOW);
    expect(move("17:20")).toMatchObject({ ok: true, appointment: { doctor_id: "arjun" } });
    expect(move("10:00").ok).toBe(false);
    expect(move("10:00", "missing").ok).toBe(false);
    expect(move("10:00", "priya")).toMatchObject({ ok: true, appointment: { doctor_id: "priya" } });
  });

  it("a one-doctor clinic books exactly as before", () => {
    const { db, clinic } = setup();
    const r = bookAppointment(db, clinic, P, { patientName: "Amit", date: "2026-12-17", time: "10:00", reason: "" }, NOW);
    expect(r).toMatchObject({ ok: true, appointment: { doctor_id: "" } });
    expect(availableSlots(db, clinic, "2026-12-17", NOW)).not.toHaveProperty("doctor");
    expect(toolsFor(clinic).find((t) => t.name === "book_appointment")!.input_schema.properties).not.toHaveProperty("doctor_id");
  });
});

describe("the receptionist with several doctors", () => {
  it("gets the doctors list and a doctor_id choice, and books the chosen doctor", async () => {
    const { ctx, clinic, ai, db } = setup([
      { tools: [{ name: "check_available_slots", input: { doctor_id: "arjun", date: "2026-12-17" } }] },
      { tools: [{ name: "book_appointment", input: { doctor_id: "arjun", patient_name: "Neha", date: "2026-12-17", time: "17:20", reason: "braces" } }] },
      { text: "Done! Neha, Dr. Arjun Rao, kal 5:20 PM." },
    ], { doctors });
    await handleEvent(ctx, textEvent(clinic, P, "braces wale doctor ke saath kal shaam"));
    const req = ai.requests[0];
    const system = JSON.stringify(req.system);
    expect(system).toContain("Dr. Arjun Rao");
    expect(system).toContain("more than one doctor");
    const book = req.tools!.find((t) => "name" in t && t.name === "book_appointment") as { input_schema: any };
    expect(book.input_schema.properties.doctor_id.enum).toEqual(["priya", "arjun"]);
    expect(book.input_schema.required).toContain("doctor_id");
    expect(JSON.stringify(ai.requests[2].messages.at(-1)!.content)).toContain("Dr. Arjun Rao");
    expect(appointmentsOn(db, clinic.id, "2026-12-17")).toEqual([expect.objectContaining({ patient_name: "Neha", time: "17:20", doctor_id: "arjun" })]);
  });

  it("names the doctor in reminders", async () => {
    const { ctx, clinic, db, sender, setNow } = setup([], { doctors });
    bookAppointment(db, clinic, P, { patientName: "Neha", date: "2026-12-17", time: "17:20", reason: "", doctorId: "arjun" }, NOW);
    setNow(NOW + 8.5 * 3600_000); // 7:30 PM, evening reminders
    await runScheduler(ctx);
    const reminder = sender.items.find((i) => i.template?.name === "appointment_reminder");
    expect(reminder?.template?.params).toEqual(["Neha", "Smile Dental Clinic (Dr. Arjun Rao)", "Thu, 17 Dec, 5:20 PM"]);
  });

  it("preflight lists each doctor's days and fails a doctor with no hours", () => {
    const env = { publicBaseUrl: "https://x.onrender.com", whatsappToken: "t", whatsappAppSecret: "s", whatsappVerifyToken: "v-long", whatsappApiBase: "https://graph.facebook.com/v21.0", anthropicApiKey: "k", aiModel: "m", demoMode: false };
    const ok = checkSettings(env, exampleClinic({ doctors })).find((c) => c.name === "Doctors");
    expect(ok).toMatchObject({ level: "ok", detail: "Dr. Priya Sharma: 6 day(s) a week; Dr. Arjun Rao: 2 day(s) a week" });
    const none = [doctors[0], { ...doctors[1], hours: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } }] as ClinicProfile["doctors"];
    expect(checkSettings(env, exampleClinic({ doctors: none })).find((c) => c.name === "Doctors")).toMatchObject({ level: "fail" });
  });
});

describe("dashboard with several doctors", () => {
  it("shows every doctor's appointments with names, and one doctor's calendar on its own", async () => {
    const s = setup([], { doctors });
    bookAppointment(s.db, s.clinic, P, { patientName: "Amit", date: "2026-12-17", time: "17:00", reason: "", doctorId: "priya" }, NOW);
    bookAppointment(s.db, s.clinic, "919822222222", { patientName: "Neha", date: "2026-12-17", time: "17:20", reason: "", doctorId: "arjun" }, NOW);
    const base = await start(s);
    const b = browser(base);
    const k = s.clinic.dashboardKey;
    const all = await b.get(`/dashboard/${s.clinic.id}?date=2026-12-17&k=${k}`);
    expect(all.html).toContain("Amit");
    expect(all.html).toContain("Neha");
    expect(all.html).toMatch(/<span class="tag"><svg[^>]*>.*?<\/svg>Dr. Arjun Rao<\/span>/);
    expect(all.html).toMatch(/class="chip on"[^>]*>All<span>2<\/span>/);

    const arjun = await b.get(`/dashboard/${s.clinic.id}?date=2026-12-17&doctor=arjun&k=${k}`);
    expect(arjun.html).toContain("Dr. Arjun Rao's appointments");
    expect(arjun.html).toContain("Neha");
    expect(arjun.html).not.toContain("Amit");
    expect(arjun.html).toContain(`name="doctor" value="arjun"`);
    expect(arjun.html).toContain("date=2026-12-18&doctor=arjun");

    // A button on one doctor's calendar comes back to that calendar.
    const neha = appointmentsOn(s.db, s.clinic.id, "2026-12-17").find((a) => a.patient_name === "Neha")!;
    const res = await fetch(`${base}/dashboard/${s.clinic.id}/appointments/${neha.id}/status`, {
      method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ k, status: "confirmed", date: "2026-12-17", doctor: "arjun" }).toString(),
    });
    expect(res.headers.get("location")).toContain("date=2026-12-17&doctor=arjun");
  });

  it("shows no doctor chips for a one-doctor clinic", async () => {
    const s = setup();
    const base = await start(s);
    const html = (await browser(base).get(`/dashboard/${s.clinic.id}?k=${s.clinic.dashboardKey}`)).html;
    expect(html).not.toContain('class="chips"');
  });
});
