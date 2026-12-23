import { describe, expect, it } from "vitest";
import { homePage, type SiteFacts } from "../src/site.js";

const facts: SiteFacts = {
  productName: "Swagatham", businessName: "Sample <Business>", businessAddress: "1 Sample Road, Sample Town",
  businessPhone: "+91 90000 00000", contactEmail: "hello@example.com", demoClinicId: "sample-clinic",
};

describe("homepage", () => {
  it("shows the product, the escaped business details and the demo link", () => {
    const html = homePage(facts);
    expect(html).toContain("<title>Swagatham");
    expect(html).toContain("Patients message, Swagatham replies");
    expect(html).not.toContain("ClinicDesk");
    expect(html).toContain("Sample &lt;Business&gt;");
    expect(html).not.toContain("Sample <Business>");
    expect(html).toContain("1 Sample Road, Sample Town");
    expect(html).toContain('href="tel:+919000000000"');
    expect(html).toContain('href="mailto:hello@example.com"');
    expect(html).toContain('href="/demo/sample-clinic"');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/data-deletion"');
  });

  it("leaves out what is not set", () => {
    const html = homePage({ ...facts, businessName: "", businessAddress: "", businessPhone: "", contactEmail: "", demoClinicId: "" });
    expect(html).not.toContain("/demo/");
    expect(html).not.toContain("mailto:");
    expect(html).not.toContain('class="contact"');
    expect(html).toContain('href="#contact"');
  });
});
