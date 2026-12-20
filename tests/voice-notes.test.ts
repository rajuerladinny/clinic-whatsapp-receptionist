import { describe, expect, it } from "vitest";
import { config } from "../src/config.js";
import { recentMessages } from "../src/db.js";
import { handleEvent } from "../src/handler.js";
import { checkSettings } from "../src/preflight.js";
import { SarvamTranscriber, type Transcriber } from "../src/voice.js";
import { parseWebhook } from "../src/whatsapp.js";
import { setup, textEvent } from "./helpers.js";

const P = "919811111111";
const AUDIO = Buffer.from("OggS fake opus bytes");

/** A fake speech-to-text service that records what it was given. */
class FakeTranscriber implements Transcriber {
  calls: { audio: Buffer; mimeType: string }[] = [];
  constructor(private result: string | Error) {}
  async transcribe(audio: Buffer, mimeType: string) {
    this.calls.push({ audio, mimeType });
    if (this.result instanceof Error) throw this.result;
    return { text: this.result, language: "hi-IN" };
  }
}

function withVoice(result: string | Error, steps: Parameters<typeof setup>[0] = [], clinic: Parameters<typeof setup>[1] = {}) {
  const s = setup(steps, clinic);
  const transcriber = new FakeTranscriber(result);
  s.ctx.transcriber = transcriber;
  s.sender.media.set("media-1", { data: AUDIO, mimeType: "audio/ogg; codecs=opus" });
  return { ...s, transcriber };
}
const voiceNote = (s: ReturnType<typeof setup>, mediaId = "media-1") =>
  textEvent(s.clinic, P, "", { type: "audio", text: undefined, mediaId, mimeType: "audio/ogg; codecs=opus" });

describe("reading voice notes from WhatsApp", () => {
  it("parses the media id and type of a voice note", () => {
    const [ev] = parseWebhook({
      entry: [{ changes: [{ field: "messages", value: {
        metadata: { phone_number_id: "123" },
        messages: [{ from: P, id: "wamid.v", timestamp: "1700000000", type: "audio", audio: { id: "9876", mime_type: "audio/ogg; codecs=opus", voice: true } }],
      } }] }],
    });
    expect(ev).toMatchObject({ kind: "message", type: "audio", mediaId: "9876", mimeType: "audio/ogg; codecs=opus" });
  });
});

describe("answering voice notes", () => {
  it("turns the voice note into text and answers it like a typed message", async () => {
    const s = withVoice("मुझे कल appointment चाहिए", [{ text: "Zaroor! Kal 10:00 AM ya 11:00 AM free hai." }]);
    await handleEvent(s.ctx, voiceNote(s));
    expect(s.transcriber.calls[0]).toMatchObject({ audio: AUDIO, mimeType: "audio/ogg; codecs=opus" });
    expect(recentMessages(s.db, s.clinic.id, P, 5).map((m) => m.body)).toContain("[Voice note] मुझे कल appointment चाहिए");
    expect(JSON.stringify(s.ai.requests[0].messages)).toContain("[Voice note] मुझे कल appointment चाहिए");
    expect(s.ai.requests[0].system).toBeDefined();
    expect(JSON.stringify(s.ai.requests[0].system)).toContain("[Voice note]");
    expect(s.sender.items.at(-1)!.text).toContain("free hai");
  });

  it("still writes down the voice note for staff when they have taken over the chat", async () => {
    const s = withVoice("Doctor sahab se baat karni hai");
    const { setPausedUntil, getOrCreatePatient } = await import("../src/db.js");
    getOrCreatePatient(s.db, s.clinic.id, P, "Amit");
    setPausedUntil(s.db, s.clinic.id, P, Date.now() * 2);
    await handleEvent(s.ctx, voiceNote(s));
    expect(recentMessages(s.db, s.clinic.id, P, 1)[0].body).toBe("[Voice note] Doctor sahab se baat karni hai");
    expect(s.ai.requests).toHaveLength(0);
    expect(s.sender.items).toHaveLength(0);
  });

  it("asks for a shorter note or typing, and alerts staff, when transcription fails", async () => {
    const s = withVoice(new Error("Sarvam speech-to-text failed (400) audio too long"));
    await handleEvent(s.ctx, voiceNote(s));
    const toPatient = s.sender.items.filter((i) => i.to === P);
    expect(toPatient.at(-1)!.text).toContain("could not understand that voice note");
    expect(s.sender.items.some((i) => i.template?.name === "staff_alert" && i.template.params[1].includes("could not be turned into text"))).toBe(true);
    expect(s.ai.requests).toHaveLength(0);
  });

  it("treats an empty transcript as a failure", async () => {
    const s = withVoice("");
    await handleEvent(s.ctx, voiceNote(s));
    expect(s.sender.items.filter((i) => i.to === P).at(-1)!.text).toContain("could not understand");
  });

  it("keeps the old 'please type' reply when voice notes are off for the clinic or the server", async () => {
    const off = withVoice("hello", [], { voiceNotes: false });
    await handleEvent(off.ctx, voiceNote(off));
    expect(off.transcriber.calls).toHaveLength(0);
    expect(off.sender.items.filter((i) => i.to === P).at(-1)!.text).toContain("can't open voice notes yet");

    const noKey = setup();
    await handleEvent(noKey.ctx, voiceNote(noKey));
    expect(noKey.sender.items.filter((i) => i.to === P).at(-1)!.text).toContain("can't open voice notes yet");
  });

  it("stops transcribing after the hourly limit for one patient", async () => {
    const steps = Array.from({ length: 20 }, () => ({ text: "ok" }));
    const s = withVoice("haan", steps);
    for (let i = 0; i < config.voiceMaxPerPatientPerHour + 1; i++) await handleEvent(s.ctx, voiceNote(s));
    expect(s.transcriber.calls).toHaveLength(config.voiceMaxPerPatientPerHour);
  });
});

describe("Sarvam speech-to-text", () => {
  it("sends the audio as a multipart form with the key header, and reads the transcript", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ request_id: "r1", transcript: "kal ka time chahiye", language_code: "hi-IN" }), { status: 200 });
    }) as unknown as typeof fetch;
    const t = new SarvamTranscriber({ apiKey: "sk-test", fetch: fakeFetch });
    const r = await t.transcribe(AUDIO, "audio/ogg; codecs=opus");
    expect(r).toEqual({ text: "kal ka time chahiye", language: "hi-IN" });
    expect(seen!.url).toBe("https://api.sarvam.ai/speech-to-text");
    expect((seen!.init.headers as Record<string, string>)["api-subscription-key"]).toBe("sk-test");
    const form = seen!.init.body as FormData;
    expect(form.get("model")).toBe("saaras:v4");
    expect(form.get("mode")).toBe("codemix");
    expect(form.get("language_code")).toBe("unknown");
    const file = form.get("file") as File;
    expect(file.name).toBe("voice.ogg");
    expect(file.type).toBe("audio/ogg");
    expect(Buffer.from(await file.arrayBuffer())).toEqual(AUDIO);
  });

  it("turns an error response into a clear error", async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 403 })) as unknown as typeof fetch;
    await expect(new SarvamTranscriber({ apiKey: "bad", fetch: fakeFetch }).transcribe(AUDIO, "audio/ogg"))
      .rejects.toThrow("Sarvam speech-to-text failed (403) Invalid API key");
  });
});

it("preflight says whether voice notes are on", () => {
  const s = setup();
  const env = { publicBaseUrl: "https://x.onrender.com", whatsappToken: "t", whatsappAppSecret: "s", whatsappVerifyToken: "v-long", anthropicApiKey: "k", whatsappApiBase: "", aiModel: "", demoMode: false };
  const find = (r: ReturnType<typeof checkSettings>) => r.find((x) => x.name === "Voice notes")!;
  expect(find(checkSettings(env, s.clinic)).level).toBe("warn");
  expect(find(checkSettings({ ...env, sarvamApiKey: "k" }, s.clinic)).level).toBe("ok");
  expect(find(checkSettings(env, { ...s.clinic, voiceNotes: false })).detail).toContain("turned off");
});
