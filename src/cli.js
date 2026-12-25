import { Command } from "commander";
import { pathToFileURL } from "node:url";
import { setVerbose, error } from "./utils/logger.js";

export const parseIntSafe = (v) => parseInt(v, 10);

const LEVELS = ["A", "AA", "AAA"];
const FORMATS = ["html", "json", "both"];

export function resolveConfig(url, options) {
  if (!LEVELS.includes(options.level)) {
    return {
      error: `Invalid WCAG level "${options.level}". Must be A, AA, or AAA.`,
    };
  }

  if (!FORMATS.includes(options.format)) {
    return {
      error: `Invalid format "${options.format}". Must be html, json, or both.`,
    };
  }

  try {
    new URL(url);
  } catch {
    return { error: `Invalid URL: "${url}"` };
  }

  const [width, height] = String(options.viewport).split("x").map(Number);
  if (!width || !height) {
    return {
      error: `Invalid viewport "${options.viewport}". Use format WxH, e.g. 1280x720.`,
    };
  }

  return {
    config: {
      url,
      depth: options.depth,
      maxPages: options.maxPages,
      concurrency: options.concurrency,
      level: options.level,
      sitemap: options.sitemap,
      urlsFile: options.urls,
      outputDir: options.output,
      format: options.format,
      screenshots: options.screenshots,
      viewport: { width, height },
      timeout: options.timeout,
      verbose: options.verbose || false,
    },
  };
}

async function defaultRun(config) {
  const { runPipeline } = await import("./pipeline.js");
  return runPipeline(config);
}

export function createProgram({
  run = defaultRun,
  exit = (code) => process.exit(code),
} = {}) {
  const program = new Command();

  program
    .name("a11ysnap")
    .description("Crawl a site and run WCAG 2.1 accessibility checks on every page")
    .version("0.1.0")
    .argument("<url>", "URL to crawl and audit")
    .option("--depth <n>", "Max crawl depth", parseIntSafe, 3)
    .option("--max-pages <n>", "Max pages to audit", parseIntSafe, 50)
    .option("--concurrency <n>", "Parallel browser pages", parseIntSafe, 3)
    .option("--level <level>", "WCAG level: A, AA, or AAA", "AA")
    .option("--sitemap <url>", "Use sitemap.xml for URL discovery")
    .option("--urls <file>", "Read URLs from a file (one per line)")
    .option("--output <dir>", "Output directory", "./a11ysnap-report")
    .option("--format <type>", "Output format: html, json, or both", "html")
    .option("--no-screenshots", "Skip screenshot capture")
    .option("--viewport <WxH>", "Browser viewport size", "1280x720")
    .option("--timeout <ms>", "Page load timeout in ms", parseIntSafe, 30000)
    .option("--verbose", "Show detailed progress")
    .exitOverride()
    .action(async (url, options) => {
      setVerbose(options.verbose || false);

      const { config, error: validationError } = resolveConfig(url, options);
      if (validationError) {
        error(validationError);
        exit(2);
        return;
      }

      const exitCode = await run(config);
      exit(exitCode);
    });

  return program;
}

export async function runCli(argv = process.argv, deps = {}) {
  const program = createProgram(deps);

  try {
    await program.parseAsync(argv);
    return 0;
  } catch (err) {
    if (
      err.code === "commander.helpDisplayed" ||
      err.code === "commander.version" ||
      err.exitCode === 0
    ) {
      return 0;
    }
    // Usage errors (missing argument, unknown option) are errors per README.
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runCli());
}
