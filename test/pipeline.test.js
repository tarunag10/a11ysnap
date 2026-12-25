import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runPipeline } from "../src/pipeline.js";

function createStubBrowser() {
  const state = {
    launches: 0,
    closes: 0,
    contextsOpened: 0,
    contextsClosed: 0,
    pages: [],
  };
  let pageId = 0;

  const browser = {
    async newContext() {
      state.contextsOpened++;
      return {
        async newPage() {
          const page = { id: pageId++ };
          state.pages.push(page);
          return page;
        },
        async close() {
          state.contextsClosed++;
        },
      };
    },
    async close() {
      state.closes++;
    },
  };

  return {
    state,
    chromium: {
      async launch() {
        state.launches++;
        return browser;
      },
    },
    browser,
  };
}

function makeViolation(id, impact = "serious") {
  return {
    id,
    impact,
    description: "Description",
    helpUrl: "https://example.com/help",
    wcagTags: ["wcag2aa"],
    nodes: [
      {
        html: "<p></p>",
        target: ["p"],
        failureSummary: "Fix it",
        screenshotPath: null,
      },
    ],
  };
}

function makePageResult(url, violations = []) {
  return {
    url,
    timestamp: "2026-03-31T00:00:00.000Z",
    pageTitle: "Page",
    loadTimeMs: 12,
    screenshotPath: null,
    violations,
  };
}

function makeConfig(overrides = {}) {
  return {
    url: "https://example.com",
    depth: 2,
    maxPages: 10,
    concurrency: 2,
    level: "AA",
    sitemap: null,
    urlsFile: null,
    outputDir: "./unused-report",
    format: "both",
    screenshots: false,
    viewport: { width: 1280, height: 720 },
    timeout: 30000,
    verbose: false,
    ...overrides,
  };
}

async function makeOutputDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "a11ysnap-pipeline-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function silentLogger() {
  return {
    info() {},
    success() {},
    warn() {},
    error() {},
    debug() {},
    blank() {},
    startSpinner() {
      return { text: "", start() {}, stop() {} };
    },
    stopSpinner() {},
  };
}

function run(config, deps = {}) {
  return runPipeline(config, { logger: silentLogger(), ...deps });
}

describe("runPipeline", () => {
  it("aggregates violations across pages and writes html and json reports", async (t) => {
    const outputDir = await makeOutputDir(t);
    const discovered = ["https://example.com", "https://example.com/about"];
    const { state, chromium } = createStubBrowser();
    let crawlArgs;
    const audited = [];
    let htmlArgs;
    let jsonResults;

    const resultA = makePageResult(discovered[0], [makeViolation("image-alt", "critical")]);
    const resultB = makePageResult(discovered[1], [makeViolation("color-contrast", "serious"), makeViolation("label")]);

    const exitCode = await run(makeConfig({ outputDir }), {
      chromium,
      autoCrawl: async (url, page, options) => {
        crawlArgs = { url, page, options };
        return discovered;
      },
      auditPage: async (page, url, options) => {
        audited.push({ page, url, options });
        return url === discovered[0] ? resultA : resultB;
      },
      generateHtmlReport: async (results, out, level) => {
        htmlArgs = { results, out, level };
        return "<html>report</html>";
      },
      generateJsonReport: (results) => {
        jsonResults = results;
        return JSON.stringify({ pages: results });
      },
    });

    assert.equal(exitCode, 1);
    assert.equal(state.launches, 1);
    assert.equal(state.closes, 1);
    assert.equal(state.contextsOpened, 3, "crawl context + one context per audited page");
    assert.equal(state.contextsClosed, 3);

    assert.equal(crawlArgs.url, "https://example.com");
    assert.deepEqual(crawlArgs.options, {
      maxDepth: 2,
      maxPages: 10,
      origin: "https://example.com",
    });
    assert.deepEqual(audited.map((entry) => entry.url), discovered);

    const auditOptions = audited[0].options;
    assert.equal(auditOptions.level, "AA");
    assert.equal(auditOptions.timeout, 30000);
    assert.equal(auditOptions.screenshots, false);
    assert.equal(auditOptions.outputDir, outputDir);
    assert.deepEqual(auditOptions.viewport, { width: 1280, height: 720 });

    assert.equal(htmlArgs.results.length, 2);
    assert.equal(htmlArgs.out, outputDir);
    assert.equal(htmlArgs.level, "AA");
    assert.deepEqual(jsonResults, [resultA, resultB]);

    assert.equal(await readFile(path.join(outputDir, "report.html"), "utf-8"), "<html>report</html>");
    const reportJson = JSON.parse(await readFile(path.join(outputDir, "report.json"), "utf-8"));
    assert.equal(reportJson.pages.length, 2);
    assert.equal(reportJson.pages[0].url, discovered[0]);
  });

  it("continues when one page audit fails and records the error", async (t) => {
    const outputDir = await makeOutputDir(t);
    const urls = ["https://example.com", "https://example.com/broken"];
    const { chromium } = createStubBrowser();
    const goodResult = makePageResult(urls[0], [makeViolation("image-alt")]);
    let capturedResults;

    const exitCode = await run(makeConfig({ outputDir, format: "json" }), {
      chromium,
      autoCrawl: async () => urls,
      auditPage: async (_page, url) => {
        if (url === urls[1]) {
          throw new Error("boom");
        }
        return goodResult;
      },
      generateJsonReport: (results) => {
        capturedResults = results;
        return JSON.stringify({ pages: results });
      },
    });

    assert.equal(exitCode, 1);
    assert.equal(capturedResults.length, 2);
    assert.equal(capturedResults[0], goodResult);
    const broken = capturedResults[1];
    assert.equal(broken.url, urls[1]);
    assert.equal(broken.pageTitle, "Error");
    assert.equal(broken.error, "boom");
    assert.deepEqual(broken.violations, []);
    assert.equal(broken.loadTimeMs, 0);
    assert.equal(broken.screenshotPath, null);
    assert.equal(typeof broken.timestamp, "string");
  });

  it("respects maxPages for discovered URLs", async (t) => {
    const outputDir = await makeOutputDir(t);
    const discovered = [
      "https://example.com/1",
      "https://example.com/2",
      "https://example.com/3",
      "https://example.com/4",
    ];
    const { chromium } = createStubBrowser();
    const audited = [];

    const exitCode = await run(makeConfig({ outputDir, maxPages: 2, format: "json" }), {
      chromium,
      autoCrawl: async () => discovered,
      auditPage: async (_page, url) => {
        audited.push(url);
        return makePageResult(url);
      },
      generateJsonReport: () => JSON.stringify({ pages: [] }),
    });

    assert.equal(exitCode, 0);
    assert.deepEqual(audited, discovered.slice(0, 2));
  });

  it("limits sitemap URLs and skips crawling", async (t) => {
    const outputDir = await makeOutputDir(t);
    const sitemapUrls = [
      "https://example.com/a",
      "https://example.com/b",
      "https://example.com/c",
    ];
    const { state, chromium } = createStubBrowser();
    const audited = [];
    let sitemapArg;
    let autoCrawlCalled = false;

    const exitCode = await run(
      makeConfig({ outputDir, sitemap: "https://example.com/sitemap.xml", maxPages: 2, format: "json" }),
      {
        chromium,
        autoCrawl: async () => {
          autoCrawlCalled = true;
          return [];
        },
        discoverFromSitemap: async (url) => {
          sitemapArg = url;
          return sitemapUrls;
        },
        auditPage: async (_page, url) => {
          audited.push(url);
          return makePageResult(url);
        },
        generateJsonReport: () => JSON.stringify({ pages: [] }),
      }
    );

    assert.equal(exitCode, 0);
    assert.equal(sitemapArg, "https://example.com/sitemap.xml");
    assert.equal(autoCrawlCalled, false);
    assert.deepEqual(audited, sitemapUrls.slice(0, 2));
    assert.equal(state.contextsOpened, 2, "only audit contexts, no crawl context");
  });

  it("uses URLs from a file instead of sitemap or crawler", async (t) => {
    const outputDir = await makeOutputDir(t);
    const fileUrls = ["https://example.com/from-file"];
    const { chromium } = createStubBrowser();
    const audited = [];
    let fileArg;
    let sitemapCalled = false;

    const exitCode = await run(
      makeConfig({ outputDir, urlsFile: "urls.txt", sitemap: "https://example.com/sitemap.xml" }),
      {
        chromium,
        autoCrawl: async () => [],
        discoverFromSitemap: async () => {
          sitemapCalled = true;
          return [];
        },
        discoverFromFile: async (filePath) => {
          fileArg = filePath;
          return fileUrls;
        },
        auditPage: async (_page, url) => {
          audited.push(url);
          return makePageResult(url);
        },
        generateHtmlReport: async () => "<html></html>",
        generateJsonReport: () => "{}",
      }
    );

    assert.equal(exitCode, 0);
    assert.equal(fileArg, "urls.txt");
    assert.equal(sitemapCalled, false);
    assert.deepEqual(audited, fileUrls);
  });

  it("captures screenshots when enabled and writes only json for json format", async (t) => {
    const outputDir = await makeOutputDir(t);
    const url = "https://example.com";
    const { chromium } = createStubBrowser();
    const pageResult = makePageResult(url, [makeViolation("image-alt")]);
    const screenshotCalls = [];

    const exitCode = await run(
      makeConfig({ outputDir, screenshots: true, format: "json", concurrency: 1 }),
      {
        chromium,
        autoCrawl: async () => [url],
        auditPage: async () => pageResult,
        captureScreenshots: async (page, result, out) => {
          screenshotCalls.push({ page, result, out });
          result.screenshotPath = "/tmp/fake.png";
          return result;
        },
        generateJsonReport: (results) => JSON.stringify({ pages: results }),
      }
    );

    assert.equal(exitCode, 1);
    assert.equal(screenshotCalls.length, 1);
    assert.equal(screenshotCalls[0].result, pageResult);
    assert.equal(screenshotCalls[0].out, outputDir);
    assert.equal(screenshotCalls[0].page.id, 1, "audit page from second context");
    assert.equal(pageResult.screenshotPath, "/tmp/fake.png");
    assert.equal(await exists(path.join(outputDir, "report.json")), true);
    assert.equal(await exists(path.join(outputDir, "report.html")), false);
  });

  it("writes only html for html format", async (t) => {
    const outputDir = await makeOutputDir(t);
    const url = "https://example.com";
    const { chromium } = createStubBrowser();
    let jsonCalled = false;

    const exitCode = await run(
      makeConfig({ outputDir, format: "html", concurrency: 1 }),
      {
        chromium,
        autoCrawl: async () => [url],
        auditPage: async () => makePageResult(url, [makeViolation("image-alt")]),
        generateHtmlReport: async () => "<html>ok</html>",
        generateJsonReport: () => {
          jsonCalled = true;
          return "{}";
        },
      }
    );

    assert.equal(exitCode, 1);
    assert.equal(jsonCalled, false);
    assert.equal(await readFile(path.join(outputDir, "report.html"), "utf-8"), "<html>ok</html>");
    assert.equal(await exists(path.join(outputDir, "report.json")), false);
  });

  it("returns 2 and closes the browser when no pages are discovered", async (t) => {
    const outputDir = await makeOutputDir(t);
    const { state, chromium } = createStubBrowser();
    let audited = false;

    const exitCode = await run(makeConfig({ outputDir }), {
      chromium,
      autoCrawl: async () => [],
      auditPage: async () => {
        audited = true;
        return makePageResult("https://example.com");
      },
    });

    assert.equal(exitCode, 2);
    assert.equal(audited, false);
    assert.equal(state.closes, 1);
    assert.equal(state.contextsClosed, 1, "crawl context closed on empty result");
    assert.equal(await exists(path.join(outputDir, "report.html")), false);
    assert.equal(await exists(path.join(outputDir, "report.json")), false);
  });

  it("returns 2 and closes browser when discovery throws", async (t) => {
    const outputDir = await makeOutputDir(t);
    const { state, chromium } = createStubBrowser();

    const exitCode = await run(makeConfig({ outputDir }), {
      chromium,
      autoCrawl: async () => {
        throw new Error("crawl exploded");
      },
    });

    assert.equal(exitCode, 2);
    assert.equal(state.closes, 1);
    assert.equal(state.contextsClosed, 1, "crawl context closed even when crawling throws");
  });

  it("returns 2 when launching the browser fails", async (t) => {
    const outputDir = await makeOutputDir(t);
    const exitCode = await run(makeConfig({ outputDir }), {
      chromium: {
        async launch() {
          throw new Error("no browser");
        },
      },
    });

    assert.equal(exitCode, 2);
  });

  it("returns 2 and closes browser when report generation throws", async (t) => {
    const outputDir = await makeOutputDir(t);
    const { state, chromium } = createStubBrowser();

    const exitCode = await run(makeConfig({ outputDir, concurrency: 1 }), {
      chromium,
      autoCrawl: async () => ["https://example.com"],
      auditPage: async () => makePageResult("https://example.com"),
      generateHtmlReport: async () => {
        throw new Error("report failure");
      },
    });

    assert.equal(exitCode, 2);
    assert.equal(state.closes, 1);
  });
});
