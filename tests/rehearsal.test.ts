import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addStaff, recentActivity } from "../src/auth.js";
import { config } from "../src/config.js";
import { openDb, upsertClinic } from "../src/db.js";
import {
  profileRevision, recordAttempt, rehearsalPlan, rehearsalReport, rehearsalStatus, savePreflight,
} from "../src/rehearsal.js";
import { NOW, exampleClinic, setup } from "./helpers.js";
import { browser, start } from "./web.js";

const checks = [{ level: "warn" as const, name: "Translation", detail: "private-provider-response" }];
const form = { run: "1", language: "hi", step: "setup", previous: "0", result: "pass" };
type Fixture = ReturnType<typeof setup>;

function invite(s: Fixture, role: "staff" | "owner") {
  const added = addStaff(s.db, s.clinic.id, {
    phone: role === "owner" ? "9800011111" : "9800022222", name: role === "owner" ? "Test Owner" : "Test Staff", role,
  });
  if (!added.ok) throw new Error(added.error);
  return added;
}

async function signIn(s: Fixture, base: string, role: "staff" | "owner") {
  const { user, setupToken } = invite(s, role);
  const b = browser(base);
  const path = `/dashboard/${s.clinic.id}/setup/${setupToken}`;
  await b.get(path);
  const done = await b.post(path, { password: "Test-pass-42", confirm: "Test-pass-42" }, false);
  expect(done.html).toContain("Rehearsal");
  return { b, user };
}

function begin(s: Fixture) {
  return savePreflight(s.db, s.clinic, profileRevision(s.db, s.clinic.id)!, config, checks, NOW);
}

describe("phone rehearsal evidence", () => {
  it("includes only enabled options and each launch language", () => {
    const { clinic } = setup([], { languages: ["te", "en"], voiceNotes: true });
    const plan = rehearsalPlan(clinic, config);
    expect(plan.languages).toEqual(["te", "en"]);
    expect(rehearsalPlan(clinic, { ...config, sarvamApiKey: "" }).steps.map(s => s.id)).not.toContain("voice");
    const enabled = rehearsalPlan({ ...clinic, payments: { ...clinic.payments, depositRupees: 100 },
      reviews: { ...clinic.reviews, link: "https://g.page/test" } }, { ...config, sarvamApiKey: "enabled" });
    expect(enabled.steps.map(s => s.id)).toEqual(expect.arrayContaining(["voice", "followup", "review", "deposit"]));
    expect(plan.steps.map(s => s.id)).not.toContain("deposit");
    expect(plan.steps.map(s => s.id)).not.toContain("review");
  });

  it("requires all steps in every language and retains failure and retest history", () => {
    const s = setup();
    const { db, clinic } = s;
    const { user } = invite(s, "owner");
    const status = () => rehearsalStatus(db, clinic, config)!;
    const record = (fields: Partial<typeof form>) => recordAttempt(db, clinic, user, config, { ...form, ...fields }, NOW + 1);
    expect(record({})).toBe(409);
    begin(s);
    expect(record({ step: "booking" })).toBe(409);
    expect(record({ result: "skipped" })).toBe(400);
    expect(record({ step: "deposit" })).toBe(400);
    expect(record({ language: "te" })).toBe(400);
    for (const language of clinic.languages) {
      expect(status().complete).toBe(false);
      for (const step of status().plan.steps) expect(record({ language, step: step.id })).toBe(303);
    }
    expect(status().complete).toBe(true);
    const retest = (result: string) => record({ step: "move", previous: String(status().get("hi", "move")!.id), result });
    expect(retest("fail")).toBe(303);
    expect(status().complete).toBe(false);
    expect(retest("blocked")).toBe(303);
    expect(status().complete).toBe(false);
    expect(retest("pass")).toBe(303);
    expect(status().complete).toBe(true);
    expect(status().attempts.filter(a => a.step === "move" && a.language === "hi").map(a => a.result))
      .toEqual(["pass", "fail", "blocked", "pass"]);
    begin(s);
    expect(status().passed).toBe(0);
    expect(record({})).toBe(409);
    expect(rehearsalReport(db, clinic, config).runs).toHaveLength(2);
  });

  it("blocks failed preflight, changed hosts, edited clinics and outdated preflight writes", () => {
    const s = setup();
    const { db, clinic } = s;
    const { user } = invite(s, "owner");
    const revision = profileRevision(db, clinic.id)!;
    savePreflight(db, clinic, revision, config, [{ level: "fail", name: "Templates", detail: "pending" }], NOW);
    expect(recordAttempt(db, clinic, user, config, form, NOW)).toBe(409);
    begin(s);
    expect(rehearsalStatus(db, clinic, { ...config, publicBaseUrl: "https://other.example.org" })?.stale).toBe(true);
    upsertClinic(db, { ...clinic, fees: "changed" });
    expect(rehearsalStatus(db, clinic, config)?.eligible).toBe(false);
    expect(() => savePreflight(db, clinic, revision, config, checks, NOW)).toThrow("Clinic changed");
  });

  it("cannot mix clinics or their tester IDs", () => {
    const s = setup();
    const { user } = invite(s, "owner");
    const other = { ...s.clinic, id: "other", phoneNumberId: "other" };
    upsertClinic(s.db, other);
    begin(s);
    expect(rehearsalStatus(s.db, other, config)).toBeUndefined();
    savePreflight(s.db, other, profileRevision(s.db, other.id)!, config, checks, NOW);
    expect(recordAttempt(s.db, other, user, config, { ...form, run: "2" }, NOW)).toBe(400);
    expect(rehearsalReport(s.db, other, config).runs.map(r => r.id)).toEqual([2]);
  });

  it("rejects the shared link, missing CSRF, stale tabs and staff exports", async () => {
    const s = setup();
    const base = await start(s);
    const path = `/dashboard/${s.clinic.id}/rehearsal`;
    const shared = browser(base);
    expect((await shared.get(path + "?k=" + s.clinic.dashboardKey)).status).toBe(403);
    expect((await shared.post(path, { ...form, k: s.clinic.dashboardKey }, false)).status).toBe(403);
    const owner = await signIn(s, base, "owner");
    expect((await owner.b.get(path)).html).toContain("Preview only");
    begin(s);
    const staff = await signIn(s, base, "staff");
    expect((await staff.b.get(path)).html).toContain("Warnings 1");
    expect((await staff.b.post(path, form, false)).status).toBe(403);
    await staff.b.get(path);
    const done = await staff.b.post(path, { ...form, staff_id: String(owner.user.id), recorded_at: "0" });
    expect(done.html).toContain("Test Staff (#" + staff.user.id + ")");
    expect(done.html).toContain('name="step" value="greeting"');
    expect((await staff.b.post(path, { ...form, result: "fail" })).status).toBe(409);
    expect((await staff.b.get(path + "/report")).status).toBe(403);
    const report = await owner.b.get(path + "/report");
    expect(JSON.parse(report.html).attempts).toMatchObject([{ staff_id: staff.user.id, recorded_at: NOW, result: "pass" }]);
    for (const value of ["private-provider-response", "Test Staff", s.clinic.dashboardKey, staff.user.phone]) {
      expect(report.html).not.toContain(value);
    }
    expect(recentActivity(s.db, s.clinic.id)[0].action).toBe("Recorded phone rehearsal");
  });
});


it("only records explicit installed-clinic preflight, and refuses to mix it with sends", () => {
  const dir = mkdtempSync(join(tmpdir(), "rehearse-"));
  const file = join(dir, "test.db");
  const db = openDb(file);
  const clinic = exampleClinic();
  upsertClinic(db, clinic);
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "scripts/preflight.ts", ...args], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, DATABASE_PATH: file, NODE_ENV: "test" },
  });
  try {
    expect(run(clinic.id, "--rehearsal", "--send-test=919800000000").status).toBe(1);
    expect(run("clinics/example-clinic.json", "--rehearsal").status).toBe(1);
    expect(run(clinic.id).status).toBe(1);
    expect(rehearsalStatus(db, clinic, config)).toBeUndefined();
    const checked = run(clinic.id, "--rehearsal");
    expect(checked.status).toBe(1);
    expect(checked.stdout).toContain("Phone rehearsal #1 recorded");
    expect(rehearsalStatus(db, clinic, config)?.run.failures).toBeGreaterThan(0);
    expect(rehearsalStatus(db, clinic, config)?.attempts).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
