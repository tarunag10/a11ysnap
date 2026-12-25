import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { createProgram, parseIntSafe, resolveConfig } from "../src/cli.js";

const binPath = path.join(import.meta.dirname, "..", "bin", "a11ysnap.js");

function makeOptions(overrides = {}) {
  return {
    depth: 3,
    maxPages: 50,
    concurrency: 3,
    level: "AA",
    sitemap: undefined,
    urls: undefined,
    output: "./a11ysnap-report",
    format: "html",
    screenshots: true,
    viewport: "1280x720",
    timeout: 30000,
    verbose: false,
    ...overrides,
  };
}

async function parseArgs(args, { exitCode = 0 } = {}) {
  let capturedConfig;
  const exitCodes = [];
  const program = createProgram({
    run: async (config) => {
      capturedConfig = config;
      return exitCode;
    },
    exit: (code) => {
      exitCodes.push(code);
    },
  });
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });

  await program.parseAsync(["node", "a11ysnap", ...args]);
  return { capturedConfig, exitCodes };
}

function runCli(args) {
  return spawnSync(process.execPath, [binPath, ...args], { encoding: "utf-8" });
}

describe("parseIntSafe", () => {
  it("parses integer strings in base 10", () => {
    assert.equal(parseIntSafe("12"), 12);
    assert.equal(parseIntSafe("08"), 8);
  });
});

describe("resolveConfig", () => {
  it("maps option values to pipeline config", () => {
    const { config, error } = resolveConfig(
      "https://example.com",
      makeOptions({
        depth: 4,
        maxPages: 20,
        concurrency: 2,
        level: "AAA",
        sitemap: "https://example.com/sitemap.xml",
        urls: "urls.txt",
        output: "./custom-report",
        format: "both",
        screenshots: false,
        viewport: "1920x1080",
        timeout: 5000,
        verbose: true,
      })
    );

    assert.equal(error, undefined);
    assert.deepEqual(config, {
      url: "https://example.com",
      depth: 4,
      maxPages: 20,
      concurrency: 2,
      level: "AAA",
      sitemap: "https://example.com/sitemap.xml",
      urlsFile: "urls.txt",
      outputDir: "./custom-report",
      format: "both",
      screenshots: false,
      viewport: { width: 1920, height: 1080 },
      timeout: 5000,
      verbose: true,
    });
  });

  it("applies configured defaults", () => {
    const { config, error } = resolveConfig("https://example.com", makeOptions());
    assert.equal(error, undefined);
    assert.equal(config.depth, 3);
    assert.equal(config.maxPages, 50);
    assert.equal(config.concurrency, 3);
    assert.equal(config.level, "AA");
    assert.equal(config.outputDir, "./a11ysnap-report");
    assert.equal(config.format, "html");
    assert.equal(config.screenshots, true);
    assert.deepEqual(config.viewport, { width: 1280, height: 720 });
    assert.equal(config.timeout, 30000);
    assert.equal(config.verbose, false);
  });

  it("rejects invalid WCAG levels", () => {
    const { error } = resolveConfig("https://example.com", makeOptions({ level: "B" }));
    assert.equal(error, 'Invalid WCAG level "B". Must be A, AA, or AAA.');
  });

  it("rejects invalid formats", () => {
    const { error } = resolveConfig("https://example.com", makeOptions({ format: "xml" }));
    assert.equal(error, 'Invalid format "xml". Must be html, json, or both.');
  });

  it("rejects invalid URLs", () => {
    const { error } = resolveConfig("not-a-url", makeOptions());
    assert.equal(error, 'Invalid URL: "not-a-url"');
  });

  it("rejects invalid viewports", () => {
    const { error } = resolveConfig("https://example.com", makeOptions({ viewport: "wide" }));
    assert.equal(
      error,
      'Invalid viewport "wide". Use format WxH, e.g. 1280x720.'
    );
  });
});

describe("createProgram argument parsing", () => {
  it("parses url, level, output and screenshot options", async () => {
    const { capturedConfig, exitCodes } = await parseArgs([
      "https://example.com",
      "--level",
      "AAA",
      "--output",
      "./custom-report",
      "--format",
      "both",
      "--no-screenshots",
      "--depth",
      "4",
      "--max-pages",
      "15",
      "--concurrency",
      "2",
      "--viewport",
      "1920x1080",
      "--timeout",
      "5000",
      "--sitemap",
      "https://example.com/sitemap.xml",
      "--urls",
      "urls.txt",
      "--verbose",
    ]);

    assert.deepEqual(capturedConfig, {
      url: "https://example.com",
      depth: 4,
      maxPages: 15,
      concurrency: 2,
      level: "AAA",
      sitemap: "https://example.com/sitemap.xml",
      urlsFile: "urls.txt",
      outputDir: "./custom-report",
      format: "both",
      screenshots: false,
      viewport: { width: 1920, height: 1080 },
      timeout: 5000,
      verbose: true,
    });
    assert.deepEqual(exitCodes, [0]);
  });

  it("uses commander defaults and enables screenshots by default", async () => {
    const { capturedConfig, exitCodes } = await parseArgs(["https://example.com"]);

    assert.equal(capturedConfig.depth, 3);
    assert.equal(capturedConfig.maxPages, 50);
    assert.equal(capturedConfig.concurrency, 3);
    assert.equal(capturedConfig.level, "AA");
    assert.equal(capturedConfig.outputDir, "./a11ysnap-report");
    assert.equal(capturedConfig.format, "html");
    assert.equal(capturedConfig.screenshots, true);
    assert.deepEqual(capturedConfig.viewport, { width: 1280, height: 720 });
    assert.equal(capturedConfig.timeout, 30000);
    assert.equal(capturedConfig.verbose, false);
    assert.deepEqual(exitCodes, [0]);
  });

  it("exits with the runner's exit code", async () => {
    const { exitCodes } = await parseArgs(["https://example.com"], { exitCode: 1 });
    assert.deepEqual(exitCodes, [1]);
  });

  it("exits 2 and skips pipeline on invalid option values", async () => {
    let runCalled = false;
    const exitCodes = [];
    const program = createProgram({
      run: async () => {
        runCalled = true;
        return 0;
      },
      exit: (code) => exitCodes.push(code),
    });
    program.configureOutput({ writeOut: () => {}, writeErr: () => {} });

    await program.parseAsync(["node", "a11ysnap", "https://example.com", "--level", "BAD"]);

    assert.equal(runCalled, false);
    assert.deepEqual(exitCodes, [2]);
  });

  it("rejects a missing url argument", async () => {
    const program = createProgram({
      run: async () => 0,
      exit: () => {},
    });
    program.configureOutput({ writeOut: () => {}, writeErr: () => {} });

    await assert.rejects(
      program.parseAsync(["node", "a11ysnap"]),
      (err) => err.code === "commander.missingArgument"
    );
  });

  it("rejects unknown options", async () => {
    const program = createProgram({
      run: async () => 0,
      exit: () => {},
    });
    program.configureOutput({ writeOut: () => {}, writeErr: () => {} });

    await assert.rejects(
      program.parseAsync(["node", "a11ysnap", "https://example.com", "--bogus"]),
      (err) => err.code === "commander.unknownOption"
    );
  });
});

describe("CLI executable", () => {
  it("prints help and exits 0", () => {
    const result = runCli(["--help"]);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /--level <level>/);
    assert.match(result.stdout, /--output <dir>/);
    assert.match(result.stdout, /--no-screenshots/);
  });

  it("prints version and exits 0", () => {
    const result = runCli(["--version"]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), "0.1.0");
  });

  it("exits 2 when the url argument is missing", () => {
    const result = runCli([]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /missing required argument 'url'/);
  });

  it("exits 2 for an invalid level", () => {
    const result = runCli(["https://example.com", "--level", "XX"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Invalid WCAG level/);
  });

  it("exits 2 for an invalid URL", () => {
    const result = runCli(["not-a-url"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Invalid URL/);
  });

  it("exits 2 for an unknown option", () => {
    const result = runCli(["https://example.com", "--bogus"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /unknown option '--bogus'/);
  });
});
