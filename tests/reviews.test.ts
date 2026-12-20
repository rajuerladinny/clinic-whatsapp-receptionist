import { describe, expect, it } from "vitest";
import { bookAppointment } from "../src/booking.js";
import { addHandover, getOrCreatePatient, setPausedUntil, resolveHandovers, setAppointmentStatus, touchInbound } from "../src/db.js";
import { checkSettings, expectedTemplates } from "../src/preflight.js";
import { runScheduler } from "../src/scheduler.js";
import { localToUtc } from "../src/time.js";
import { NOW, setup } from "./helpers.js";

const P = "919811111111";
const LINK = "https://g.page/r/CaBcDeFgHiJkEBM/review";
const at = (date: string, time: string) => localToUtc(date, time, "Asia/Kolkata");
const reviews = { link: LINK, delayHours: 2, sendFromHour: 9, sendUntilHour: 20, repeatAfterDays: 180 };

/** A clinic with review requests on, and a 10:00 appointment tomorrow (Thu 17 Dec) that the patient came to. */
function cameTomorrow(s: ReturnType<typeof setup>, time = "10:00", wa = P) {
  getOrCreatePatient(s.db, s.clinic.id, wa, "Amit Kumar");
  const r = bookAppointment(s.db, s.clinic, wa, { patientName: "Amit", date: "2026-12-17", time, reason: "" }, NOW);
  if (!r.ok) throw new Error(r.error);
  setAppointmentStatus(s.db, r.appointment.id, "attended");
  return r.appointment;
}
const reviewSends = (s: ReturnType<typeof setup>) =>
  s.sender.items.filter((i) => i.template?.name === "review_request" || i.text?.includes(LINK));

describe("Google review requests", () => {
  it("are off until the clinic adds its review link", async () => {
    const s = setup();
    cameTomorrow(s);
    await runScheduler(s.ctx, at("2026-12-17", "13:00"));
    expect(reviewSends(s)).toHaveLength(0);
    expect(expectedTemplates(s.clinic).map((t) => t.name)).not.toContain("review_request");
  });

  it("asks once, 2 hours after the visit, with the template when the chat window is closed", async () => {
    const s = setup([], { reviews });
    const appt = cameTomorrow(s);
    await runScheduler(s.ctx, at("2026-12-17", "11:59"));
    expect(reviewSends(s)).toHaveLength(0);
    await runScheduler(s.ctx, at("2026-12-17", "12:00"));
    expect(reviewSends(s)).toHaveLength(1);
    expect(s.sender.items.at(-1)).toMatchObject({
      kind: "template", to: P, template: { name: "review_request", params: ["Amit Kumar", "Smile Dental Clinic", LINK] },
    });
    await runScheduler(s.ctx, at("2026-12-17", "12:05"));
    expect(reviewSends(s)).toHaveLength(1);
  });

  it("sends a plain message (no template charge) when the patient wrote in the last day", async () => {
    const s = setup([], { reviews });
    cameTomorrow(s);
    touchInbound(s.db, s.clinic.id, P, at("2026-12-17", "09:00"));
    await runScheduler(s.ctx, at("2026-12-17", "12:00"));
    const sent = reviewSends(s);
    expect(sent).toHaveLength(1);
    expect(sent[0].kind).toBe("text");
    expect(sent[0].text).toContain("Google");
  });

  it("only asks patients marked Came", async () => {
    const s = setup([], { reviews });
    const appt = cameTomorrow(s);
    setAppointmentStatus(s.db, appt.id, "no_show");
    await runScheduler(s.ctx, at("2026-12-17", "13:00"));
    expect(reviewSends(s)).toHaveLength(0);
  });

  it("waits for sending hours instead of messaging late at night", async () => {
    const s = setup([], { reviews });
    cameTomorrow(s, "19:30");
    await runScheduler(s.ctx, at("2026-12-17", "21:30"));
    expect(reviewSends(s)).toHaveLength(0);
    await runScheduler(s.ctx, at("2026-12-18", "09:00"));
    expect(reviewSends(s)).toHaveLength(1);
  });

  it("waits while staff are handling the chat, then asks", async () => {
    const s = setup([], { reviews });
    cameTomorrow(s);
    addHandover(s.db, s.clinic.id, P, "patient_request", "Asked about the bill");
    await runScheduler(s.ctx, at("2026-12-17", "12:00"));
    expect(reviewSends(s)).toHaveLength(0);
    resolveHandovers(s.db, s.clinic.id, P);
    setPausedUntil(s.db, s.clinic.id, P, at("2026-12-17", "15:00"));
    await runScheduler(s.ctx, at("2026-12-17", "14:00"));
    expect(reviewSends(s)).toHaveLength(0);
    await runScheduler(s.ctx, at("2026-12-17", "15:00"));
    expect(reviewSends(s)).toHaveLength(1);
  });

  it("does not ask the same patient again within 6 months", async () => {
    const s = setup([], { reviews });
    cameTomorrow(s, "10:00");
    await runScheduler(s.ctx, at("2026-12-17", "12:00"));
    const r = bookAppointment(s.db, s.clinic, P, { patientName: "Amit", date: "2026-12-26", time: "10:00", reason: "" }, at("2026-12-20", "10:00"));
    if (!r.ok) throw new Error(r.error);
    setAppointmentStatus(s.db, r.appointment.id, "attended");
    await runScheduler(s.ctx, at("2026-12-26", "13:00"));
    expect(reviewSends(s)).toHaveLength(1);
  });

  it("gives up if the visit is marked Came more than 3 days later", async () => {
    const s = setup([], { reviews });
    cameTomorrow(s);
    await runScheduler(s.ctx, at("2026-12-20", "11:00"));
    expect(reviewSends(s)).toHaveLength(0);
  });

  it("never asks a staff phone", async () => {
    const s = setup([], { reviews });
    cameTomorrow(s, "10:00", s.clinic.staffPhones[0]);
    await runScheduler(s.ctx, at("2026-12-17", "12:00"));
    expect(reviewSends(s)).toHaveLength(0);
  });

  it("a failed send is not retried", async () => {
    const s = setup([], { reviews });
    cameTomorrow(s);
    let calls = 0;
    s.sender.sendTemplate = async () => { calls++; throw new Error("template not approved"); };
    await runScheduler(s.ctx, at("2026-12-17", "12:00"));
    await runScheduler(s.ctx, at("2026-12-17", "12:01"));
    expect(calls).toBe(1);
  });

  it("preflight warns when the link is missing or not a Google address", () => {
    const s = setup();
    const env = { publicBaseUrl: "https://x.onrender.com", whatsappToken: "t", whatsappAppSecret: "s", whatsappVerifyToken: "v-long", anthropicApiKey: "k", whatsappApiBase: "", aiModel: "", demoMode: false } as any;
    const find = (r: ReturnType<typeof checkSettings>) => r.find((x) => x.name === "Google review link")!;
    expect(find(checkSettings(env, s.clinic)).level).toBe("warn");
    expect(find(checkSettings(env, { ...s.clinic, reviews: { ...reviews, link: "https://example.com/r" } })).level).toBe("warn");
    expect(find(checkSettings(env, { ...s.clinic, reviews })).level).toBe("ok");
    expect(expectedTemplates({ ...s.clinic, reviews }).at(-1)).toEqual({ name: "review_request", params: 3, quickReplies: 0 });
  });
});
