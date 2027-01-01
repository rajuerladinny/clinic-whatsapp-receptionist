import { describe, expect, it } from "vitest";
import { deletePatientData, openDb, addMessage, getOrCreatePatient, insertAppointment, addHandover } from "../src/db.js";
import { deletionPage, privacyPage, type PolicyFacts } from "../src/privacy.js";

const facts: PolicyFacts = { operatorName: "Acme <Tech>", privacyEmail: "privacy@example.com", voiceNotes: true, offsiteBackups: false, hostingProvider: "Oracle Cloud", backupCopies: 7, offsiteRetentionDays: 30 };

describe("privacy pages", () => {
  it("names the operator, escaped, and the contact email", () => {
    const html = privacyPage(facts);
    expect(html).toContain("Acme &lt;Tech&gt;");
    expect(html).not.toContain("Acme <Tech>");
    expect(html).toContain('href="mailto:privacy@example.com"');
    expect(html).toContain('href="/data-deletion"');
  });

  it("lists Sarvam and off-site backups only when they are used", () => {
    expect(privacyPage(facts)).toContain("Sarvam AI");
    expect(privacyPage(facts)).not.toContain("Off-site backup storage");
    const other = privacyPage({ ...facts, voiceNotes: false, offsiteBackups: true });
    expect(other).not.toContain("Sarvam AI");
    expect(other).toContain("Off-site backup storage");
  });

  it("shows the actual host and separates local copy counts from off-site expiry", () => {
    expect(privacyPage(facts)).toContain("Oracle Cloud");
    expect(privacyPage(facts)).not.toContain("Render");
    expect(privacyPage({ ...facts, hostingProvider: "<Hosting>" })).toContain("&lt;Hosting&gt;");
    for (const page of [privacyPage, deletionPage]) {
      expect(page(facts)).not.toContain("expire copies after");
      const html = page({ ...facts, offsiteBackups: true });
      expect(html).toContain("7 local backup copies");
      expect(html).toContain("expire copies after 30 days");
    }
  });

  it("still makes sense before the operator details are set", () => {
    const html = deletionPage({ ...facts, operatorName: "", privacyEmail: "" });
    expect(html).toContain("the clinic you messaged");
    expect(html).not.toContain("mailto:");
    expect(html).toContain("7 local backup copies");
    expect(html).not.toContain("7 days");
  });
});

describe("deletePatientData", () => {
  it("removes one patient's data at one clinic and nothing else", () => {
    const db = openDb(":memory:");
    for (const c of ["c1", "c2"]) db.prepare("INSERT INTO clinics (id, phone_number_id, profile, updated_at) VALUES (?, ?, '{}', 0)").run(c, `pn-${c}`);
    const at = Date.UTC(2026, 11, 20);
    for (const [c, w] of [["c1", "911111111111"], ["c1", "912222222222"], ["c2", "911111111111"]]) {
      getOrCreatePatient(db, c, w, "Name");
      addMessage(db, c, w, "patient", "hello", at);
      insertAppointment(db, { clinic_id: c, wa_id: w, patient_name: "Name", date: "2026-12-24", time: "10:00", start_at: at, reason: "" }, at);
      addHandover(db, c, w, "patient_request", "call me");
    }
    db.prepare("INSERT INTO activity (clinic_id, action, detail, created_at) VALUES ('c1', 'Replied', '+911111111111: hi', ?)").run(at);

    const removed = deletePatientData(db, "c1", "911111111111");
    expect(removed).toMatchObject({ patients: 1, messages: 1, appointments: 1, handovers: 1, activity: 1 });
    const n = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
    expect(n("SELECT COUNT(*) n FROM messages WHERE clinic_id='c1' AND wa_id='911111111111'")).toBe(0);
    expect(n("SELECT COUNT(*) n FROM messages WHERE clinic_id='c1' AND wa_id='912222222222'")).toBe(1);
    expect(n("SELECT COUNT(*) n FROM messages WHERE clinic_id='c2' AND wa_id='911111111111'")).toBe(1);
    expect(n("SELECT COUNT(*) n FROM appointments")).toBe(2);
  });
});
