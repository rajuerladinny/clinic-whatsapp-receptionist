// Voice notes: download the audio from WhatsApp and turn it into text with Sarvam AI's
// speech-to-text API (Indian languages, Hinglish), so the receptionist can answer it.
// The request format follows Sarvam's official `sarvamai` SDK: POST {base}/speech-to-text,
// multipart form, key in the `api-subscription-key` header.

export interface Transcript {
  text: string;
  /** BCP-47 code of the main language heard, e.g. "hi-IN", when the service reports it. */
  language?: string;
}

/** Anything that turns a recording into text. Swap the implementation to change provider. */
export interface Transcriber {
  transcribe(audio: Buffer, mimeType: string): Promise<Transcript>;
}

export class SarvamTranscriber implements Transcriber {
  constructor(private opts: {
    apiKey: string;
    baseUrl?: string;
    /** saaras:v4 is Sarvam's current speech-to-text model. */
    model?: string;
    /** "codemix" keeps English words (appointment, doctor) in English and Indian words in their own
     *  script, which suits Hinglish speech. Other modes: transcribe, translit, translate, verbatim. */
    mode?: string;
    fetch?: typeof fetch;
  }) {}

  async transcribe(audio: Buffer, mimeType: string): Promise<Transcript> {
    const form = new FormData();
    const type = mimeType.split(";")[0].trim() || "audio/ogg";
    form.append("file", new Blob([new Uint8Array(audio)], { type }), `voice.${extensionFor(type)}`);
    form.append("model", this.opts.model ?? "saaras:v4");
    form.append("mode", this.opts.mode ?? "codemix");
    form.append("language_code", "unknown"); // let the service detect the language
    const res = await (this.opts.fetch ?? fetch)(`${(this.opts.baseUrl ?? "https://api.sarvam.ai").replace(/\/$/, "")}/speech-to-text`, {
      method: "POST",
      headers: { "api-subscription-key": this.opts.apiKey },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = body?.error?.message ?? body?.detail ?? body?.message ?? "";
      throw new Error(`Sarvam speech-to-text failed (${res.status}) ${typeof detail === "string" ? detail : JSON.stringify(detail)}`.slice(0, 300));
    }
    return { text: String(body?.transcript ?? "").trim(), language: body?.language_code ?? undefined };
  }
}

function extensionFor(mime: string): string {
  if (mime.includes("ogg") || mime.includes("opus")) return "ogg";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  if (mime.includes("mp4") || mime.includes("m4a") || mime.includes("aac")) return "m4a";
  if (mime.includes("amr")) return "amr";
  if (mime.includes("wav")) return "wav";
  return "ogg";
}

/** Label put in front of a transcribed voice note in the chat history (staff and Claude see it). */
export const VOICE_PREFIX = "[Voice note] ";
