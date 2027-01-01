import { describe, expect, it } from "vitest";
import { demoPage, timeChoices, waFormat } from "../src/demo.js";
import { exampleClinic, setup } from "./helpers.js";
import { createServer } from "../src/server.js";
import type { AddressInfo } from "node:net";

describe("WhatsApp formatting on the demo page", () => {
  it("shows *bold*, _italic_, ~strike~ and ```code``` the way WhatsApp does", () => {
    expect(waFormat("*Timings:*\nMon–Fri")).toBe("<b>Timings:</b>\nMon–Fri");
    expect(waFormat("Come _on time_, please")).toBe("Come <i>on time</i>, please");
    expect(waFormat("~old~ new")).toBe("<s>old</s> new");
    expect(waFormat("Code ```A1```")).toBe("Code <code>A1</code>");
    expect(waFormat("*పేరు:* E.Raju")).toBe("<b>పేరు:</b> E.Raju");
  });

  it("leaves stars alone when they are not formatting", () => {
    expect(waFormat("2 * 3 = 6")).toBe("2 * 3 = 6");
    expect(waFormat("* not bold *")).toBe("* not bold *");
    expect(waFormat("file_name_here")).toBe("file_name_here");
    expect(waFormat("*one\nline only*")).toBe("*one\nline only*");
  });

  it("makes links clickable without the full stop after them", () => {
    expect(waFormat("Map: https://maps.example.com/x?a=1.")).toBe('Map: <a href="https://maps.example.com/x?a=1" target="_blank" rel="noopener">https://maps.example.com/x?a=1</a>.');
  });

  it("never lets a message become HTML", () => {
    const out = waFormat('<img src=x onerror="alert(1)"> *<script>*');
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<script");
    expect(out).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(waFormat('https://x.com/"onmouseover=alert(1)')).not.toContain('"onmouseover');
  });
});

describe("the demo page", () => {
  it("looks like a WhatsApp chat and carries the same formatter", async () => {
    const html = demoPage(exampleClinic());
    expect(html).toContain("Smile Dental Clinic");
    expect(html).toContain("no real messages are sent");
    expect(html).toContain("function waFormat");
    expect(demoPage(exampleClinic({ name: 'Dr <Rao> "Smiles"' }))).toContain("Dr &lt;Rao&gt; &quot;Smiles&quot;");
    expect(html).toContain("max-width:480px");
  });

  it("uses only the fictional clinic even if the host has the same clinic id", async () => {
    const s = setup([], { name: 'Dr <Rao> "Smiles"' });
    const server = createServer(s.ctx, { demo: true }).listen(0);
    await new Promise((r) => server.once("listening", r));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const html = await (await fetch(`${base}/demo/${s.clinic.id}`)).text();
      expect(html).toContain("Smile Dental Clinic");
      expect(html).not.toContain("<Rao>");
    } finally { server.close(); }
  });
});

describe("free times as pills", () => {
  it("turns a list of times into choices and takes them out of the message", () => {
    const msg = "రేపు ఖాళీ సమయాలు:\n\n- 10:00 AM\n- 11:00 AM\n- 5:00 PM\n\nదయచేసి సమయాన్ని ఎంచుకోండి.";
    expect(timeChoices(msg)).toEqual({ text: "రేపు ఖాళీ సమయాలు:\n\nదయచేసి సమయాన్ని ఎంచుకోండి.", times: ["10:00 AM", "11:00 AM", "5:00 PM"] });
  });

  it("reads numbered lists and other ways of writing times", () => {
    expect(timeChoices("Free:\n1. 10.30 a.m.\n2) 6:00 pm").times).toEqual(["10:30 AM", "6:00 PM"]);
    expect(timeChoices("• 17:00\n• 17:20").times).toEqual(["17:00", "17:20"]);
  });

  it("leaves messages alone when there is no real list of times", () => {
    const one = "Your visit:\n- 10:00 AM\nSee you!";
    expect(timeChoices(one)).toEqual({ text: one, times: [] });
    const notTimes = "Bring:\n- reports\n- old prescription";
    expect(timeChoices(notTimes).times).toEqual([]);
    expect(timeChoices("Open 10:00 AM - 1:30 PM and 5:00 PM - 8:30 PM").times).toEqual([]);
  });

  it("puts the pills on the page", () => {
    expect(demoPage(exampleClinic())).toContain("function timeChoices");
  });
});
