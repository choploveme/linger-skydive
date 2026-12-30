#!/usr/bin/env node
// Known targets isolate fixture setup, input and verification costs. No agent score.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdirSync, writeFileSync } from "node:fs";
import { read } from "./suites.mjs";
const dir = process.argv[2],
  modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
if (!dir || !modulePath)
  throw Error(
    "Pass a new output directory and set PLAYWRIGHT_MODULE_PATH to the installed Playwright module.",
  );
const { chromium } = await import(pathToFileURL(modulePath).href);
const t = read("benchmarks/capbench/tasks-v0.1.json").find(
  (x) => x.id === "ms_settings_modal",
);
mkdirSync(dir, { mode: 0o700 });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
});
const report = {
  scope: "known-target fixture only",
  accepted: false,
  version: browser.version(),
  samples: [],
};
try {
  for (let i = 0; i < 22; i++) {
    const start = performance.now(),
      page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    try {
      await page.route("**/*", (r) => r.abort());
      await page.setContent(t.html, { waitUntil: "load" });
      await page.waitForTimeout(150);
      const action = performance.now(),
        shots = i === 0,
        negative = i === 1;
      const ids = [
        "tab-settings",
        "toggle-sync",
        "btn-save",
        negative ? "btn-cancel-modal" : "btn-apply",
      ];
      const snapshot = async (name) => {
        if (shots) await page.screenshot({ path: join(dir, name + ".png") });
      };
      await snapshot("before");
      for (const id of ids) {
        const target = await page.evaluate((id) => {
          const el = globalThis.document.getElementById(id),
            { x, y, width: w, height: h } = el.getBoundingClientRect(),
            cx = x + w / 2,
            cy = y + h / 2;
          return w > 0 &&
            h > 0 &&
            !el.disabled &&
            globalThis.document.elementFromPoint(cx, cy) === el
            ? [cx, cy]
            : null;
        }, id);
        if (!target) throw Error("Target absent or obscured: " + id);
        await page.mouse.click(...target);
        await snapshot(id);
        if (id === "btn-save" && !(await page.locator("#modal").isVisible()))
          throw Error("Modal never opened");
      }
      const result = await page.evaluate(() => globalThis.__CAP);
      const open = await page.locator("#modal").isVisible();
      const now = performance.now();
      const applied =
        result.done === true &&
        result.failed === false &&
        result.reason === "applied" &&
        result.clicks === 4;
      const cancelled =
        !open &&
        result.done === false &&
        result.failed === false &&
        result.reason === "" &&
        result.clicks === 4;
      if (result.step !== 3 || !(negative ? cancelled : applied && open))
        throw Error("Unexpected fixture outcome");
      if (negative) report.negative = { ids, result, open };
      else if (shots) report.observed = { ids, result, open };
      else
        report.samples.push({
          setupMs: action - start,
          actionMs: now - action,
          wholeMs: now - start,
        });
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
writeFileSync(join(dir, "pilot.json"), JSON.stringify(report, null, 2) + "\n");
console.log(
  JSON.stringify({
    accepted: false,
    scope: report.scope,
    n: report.samples.length,
    negativeRejected: true,
  }),
);
