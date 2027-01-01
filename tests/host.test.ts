import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openHost } from "../src/host.js";

describe("host selection", () => {
  it("leaves the configured database untouched in standby", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "standby-"));
    try {
      const host = openHost(path.join(dir, "clinic.db"), true);
      expect(host.db.memory).toBe(true);
      expect(fs.readdirSync(dir)).toEqual([]);
      host.close();
    } finally {
      fs.rmSync(dir, { force: true, recursive: true });
    }
  });

  it("excludes a second scheduler on the same disk and permits a clean restart", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "single-host-"));
    const file = path.join(dir, "clinic.db");
    const active = openHost(file, false);
    try {
      expect(() => openHost(file, false)).toThrow("reserve the scheduler");
      const standby = openHost(file, true);
      standby.close();
      expect(active.db.prepare("SELECT 1").get()).toBeDefined();
      active.close();
      openHost(file, false).close();
    } finally {
      if (active.db.open) active.close();
      fs.rmSync(dir, { force: true, recursive: true });
    }
  });
});
