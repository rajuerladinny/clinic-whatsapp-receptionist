import type Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import type { MessagesClient } from "../src/ai.js";
import { ClinicProfile } from "../src/clinic.js";
import { type Db, openDb, upsertClinic } from "../src/db.js";
import type { AppCtx } from "../src/handler.js";
import { localToUtc } from "../src/time.js";
import { OutboxSender } from "../src/whatsapp.js";

export function exampleClinic(overrides: Partial<ClinicProfile> = {}): ClinicProfile {
  const raw = JSON.parse(fs.readFileSync(new URL("../clinics/example-clinic.json", import.meta.url), "utf8"));
  return ClinicProfile.parse({ ...raw, ...overrides });
}

/** Wednesday 16 Dec 2026, 11:00 IST. */
export const NOW = localToUtc("2026-12-16", "11:00", "Asia/Kolkata");

type Step = { text?: string; tools?: { name: string; input: Record<string, unknown> }[]; stop?: Anthropic.StopReason };

/** A fake Claude that plays back scripted turns and records requests. */
export class FakeClaude implements MessagesClient {
  requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  constructor(private steps: Step[]) {}
  messages = {
    create: async (params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> => {
      this.requests.push(structuredClone(params));
      const step = this.steps.shift() ?? { text: "ok" };
      const content: any[] = [];
      if (step.text) content.push({ type: "text", text: step.text, citations: null });
      (step.tools ?? []).forEach((t, i) => content.push({ type: "tool_use", id: `tu_${this.requests.length}_${i}`, name: t.name, input: t.input }));
      return {
        id: "msg_fake", type: "message", role: "assistant", model: params.model, content,
        stop_reason: step.stop ?? (step.tools?.length ? "tool_use" : "end_turn"),
        stop_sequence: null, usage: {} as any,
      } as Anthropic.Message;
    },
  };
}

export function setup(steps: Step[] = [], clinicOverrides: Partial<ClinicProfile> = {}) {
  const db: Db = openDb(":memory:");
  const clinic = exampleClinic(clinicOverrides);
  upsertClinic(db, clinic);
  const sender = new OutboxSender();
  const ai = new FakeClaude(steps);
  let now = NOW;
  const ctx: AppCtx = { db, sender, ai, now: () => now };
  return { db, clinic, sender, ai, ctx, setNow: (t: number) => { now = t; } };
}

let n = 0;
export function textEvent(clinic: ClinicProfile, from: string, text: string, extra: Record<string, unknown> = {}) {
  return { kind: "message" as const, phoneNumberId: clinic.phoneNumberId, from, id: `wamid.${++n}`, timestamp: NOW, type: "text", text, ...extra };
}
