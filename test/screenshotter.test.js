import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { captureScreenshots, sanitizeFilename } from "../src/screenshotter.js";

function createFakePage(options = {}) {
  const events = [];
  const page = {
    events,
    async screenshot({ path: filePath, fullPage }) {
      events.push({ type: "pageScreenshot", path: filePath, fullPage });
    },
    locator(selector) {
      events.push({ type: "locator", selector });
      if (options.locatorError && options.locatorError(selector)) {
        throw new Error("locator failed");
      }
      const element = {
        async isVisible() {
          events.push({ type: "isVisible", selector });
          if (options.visibleError && options.visibleError(selector)) {
            throw new Error("visibility failed");
          }
          if (options.visible) {
            return options.visible(selector);
          }
          return true;
        },
        async screenshot({ path: filePath }) {
          events.push({ type: "elementScreenshot", selector, path: filePath });
          if (options.elementScreenshotError && options.elementScreenshotError(selector)) {
            throw new Error("element screenshot failed");
          }
        },
      };
      return { first: () => element };
    },
    async evaluate(fn, selector) {
      events.push({ type: "evaluate", selector });
      // Exercise the callback so it is covered syntactically.
      if (typeof fn === "function") {
        const fakeDocument = {
          querySelector: () => ({ style: { outline: "", outlineOffset: "" } }),
        };
        const previousDocument = globalThis.document;
        globalThis.document = fakeDocument;
        try {
          fn(selector);
        } finally {
          if (previousDocument === undefined) {
            delete globalThis.document;
          } else {
            globalThis.document = previousDocument;
          }
        }
      }
    },
  };
  return page;
}

async function makeOutputDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "a11ysnap-screens-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function isDirectory(dir) {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

describe("sanitizeFilename", () => {
  it("strips the protocol and replaces non-alphanumeric characters", () => {
    assert.equal(
      sanitizeFilename("https://example.com/a b?x=1#frag"),
      "example_com_a_b_x_1_frag"
    );
  });

  it("handles http URLs without leaving the protocol in the filename", () => {
    assert.equal(sanitizeFilename("http://example.com/"), "example_com_");
  });

  it("truncates to 100 characters", () => {
    const result = sanitizeFilename(`https://example.com/${"a".repeat(200)}`);
    assert.equal(result.length, 100);
    assert.equal(result, "example_com_" + "a".repeat(88));
  });
});

describe("captureScreenshots", () => {
  it("creates the screenshots dir, captures full page and element screenshots", async (t) => {
    const baseDir = await makeOutputDir(t);
    const outputDir = path.join(baseDir, "nested", "report");
    const page = createFakePage();
    const pageResult = {
      url: "https://example.com/a b?x=1",
      violations: [
        {
          id: "image-alt",
          nodes: [
            { target: ["img.logo"], screenshotPath: null },
            { target: ["img.hero"], screenshotPath: null },
          ],
        },
      ],
    };

    await captureScreenshots(page, pageResult, outputDir);

    const screenshotsDir = path.join(outputDir, "screenshots");
    assert.equal(await isDirectory(screenshotsDir), true);

    const safeName = "example_com_a_b_x_1";
    const fullPagePath = path.join(screenshotsDir, `${safeName}_full.png`);
    assert.equal(pageResult.screenshotPath, fullPagePath);
    assert.equal(pageResult.violations[0].nodes[0].screenshotPath, path.join(screenshotsDir, `${safeName}_image-alt_0.png`));
    assert.equal(pageResult.violations[0].nodes[1].screenshotPath, path.join(screenshotsDir, `${safeName}_image-alt_1.png`));

    const pageShots = page.events.filter((event) => event.type === "pageScreenshot");
    assert.deepEqual(pageShots, [{ type: "pageScreenshot", path: fullPagePath, fullPage: true }]);

    const elementShots = page.events.filter((event) => event.type === "elementScreenshot");
    assert.deepEqual(
      elementShots.map((event) => ({ selector: event.selector, path: event.path })),
      [
        { selector: "img.logo", path: pageResult.violations[0].nodes[0].screenshotPath },
        { selector: "img.hero", path: pageResult.violations[0].nodes[1].screenshotPath },
      ]
    );

    const evaluates = page.events.filter((event) => event.type === "evaluate");
    assert.deepEqual(
      evaluates.map((event) => event.selector),
      ["img.logo", "img.logo", "img.hero", "img.hero"],
      "highlight is added and removed for each captured element"
    );
  });

  it("still captures the full page when there are no violations", async (t) => {
    const outputDir = await makeOutputDir(t);
    const page = createFakePage();
    const pageResult = { url: "https://example.com", violations: [], screenshotPath: null };

    const returned = await captureScreenshots(page, pageResult, outputDir);

    assert.equal(returned, pageResult);
    assert.equal(pageResult.screenshotPath, path.join(outputDir, "screenshots", "example_com_full.png"));
    assert.equal(page.events.filter((event) => event.type === "elementScreenshot").length, 0);
  });

  it("skips invisible elements and nodes without a selector", async (t) => {
    const outputDir = await makeOutputDir(t);
    const page = createFakePage({ visible: (selector) => selector !== "hidden" });
    const pageResult = {
      url: "https://example.com/page",
      violations: [
        {
          id: "color-contrast",
          nodes: [
            { target: ["hidden"], screenshotPath: null },
            { target: [], screenshotPath: null },
            { target: ["visible"], screenshotPath: null },
          ],
        },
      ],
    };

    await captureScreenshots(page, pageResult, outputDir);

    assert.equal(pageResult.violations[0].nodes[0].screenshotPath, null);
    assert.equal(pageResult.violations[0].nodes[1].screenshotPath, null);
    assert.equal(
      pageResult.violations[0].nodes[2].screenshotPath,
      path.join(outputDir, "screenshots", "example_com_page_color-contrast_2.png")
    );
    const locators = page.events.filter((event) => event.type === "locator").map((event) => event.selector);
    assert.deepEqual(locators, ["hidden", "visible"]);
  });

  it("continues after an element screenshot error", async (t) => {
    const outputDir = await makeOutputDir(t);
    const page = createFakePage({ elementScreenshotError: (selector) => selector === "bad" });
    const pageResult = {
      url: "https://example.com/page",
      violations: [
        {
          id: "image-alt",
          nodes: [
            { target: ["bad"], screenshotPath: null },
            { target: ["good"], screenshotPath: null },
          ],
        },
      ],
    };

    await assert.doesNotReject(() => captureScreenshots(page, pageResult, outputDir));

    assert.equal(pageResult.violations[0].nodes[0].screenshotPath, null);
    assert.equal(
      pageResult.violations[0].nodes[1].screenshotPath,
      path.join(outputDir, "screenshots", "example_com_page_image-alt_1.png")
    );
    assert.equal(pageResult.screenshotPath, path.join(outputDir, "screenshots", "example_com_page_full.png"));
  });

  it("continues when a locator throws", async (t) => {
    const outputDir = await makeOutputDir(t);
    const page = createFakePage({ locatorError: (selector) => selector === "bad" });
    const pageResult = {
      url: "https://example.com/page",
      violations: [
        {
          id: "image-alt",
          nodes: [
            { target: ["bad"], screenshotPath: null },
            { target: ["good"], screenshotPath: null },
          ],
        },
      ],
    };

    await captureScreenshots(page, pageResult, outputDir);

    assert.equal(pageResult.violations[0].nodes[0].screenshotPath, null);
    assert.equal(
      pageResult.violations[0].nodes[1].screenshotPath,
      path.join(outputDir, "screenshots", "example_com_page_image-alt_1.png")
    );
  });
});
