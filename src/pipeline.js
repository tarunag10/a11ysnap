import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { autoCrawl, discoverFromSitemap, discoverFromFile } from "./crawler.js";
import { auditPage } from "./auditor.js";
import { captureScreenshots } from "./screenshotter.js";
import { generateHtmlReport } from "./reporter/html-reporter.js";
import { generateJsonReport } from "./reporter/json-reporter.js";
import {
  info,
  success,
  warn,
  error,
  debug,
  startSpinner,
  stopSpinner,
} from "./utils/logger.js";

export async function runPipeline(config, deps = {}) {
  const {
    chromium: chromiumImpl = chromium,
    autoCrawl: autoCrawlImpl = autoCrawl,
    discoverFromSitemap: discoverFromSitemapImpl = discoverFromSitemap,
    discoverFromFile: discoverFromFileImpl = discoverFromFile,
    auditPage: auditPageImpl = auditPage,
    captureScreenshots: captureScreenshotsImpl = captureScreenshots,
    generateHtmlReport: generateHtmlReportImpl = generateHtmlReport,
    generateJsonReport: generateJsonReportImpl = generateJsonReport,
    logger = {},
  } = deps;

  const log = {
    info,
    success,
    warn,
    error,
    debug,
    startSpinner,
    stopSpinner,
    blank: () => console.log(""),
    ...logger,
  };

  const {
    url,
    depth,
    maxPages,
    concurrency,
    level,
    sitemap,
    urlsFile,
    outputDir,
    format,
    screenshots,
    viewport,
    timeout,
  } = config;

  // --- Phase 1: URL Discovery ---
  log.info("Phase 1: Discovering URLs...");
  let browser;
  let urls;

  try {
    browser = await chromiumImpl.launch();

    if (urlsFile) {
      urls = await discoverFromFileImpl(urlsFile);
      log.info(`Loaded ${urls.length} URLs from file`);
    } else if (sitemap) {
      urls = await discoverFromSitemapImpl(sitemap);
      log.info(`Found ${urls.length} URLs from sitemap`);
    } else {
      const crawlContext = await browser.newContext();
      const crawlPage = await crawlContext.newPage();
      try {
        urls = await autoCrawlImpl(url, crawlPage, {
          maxDepth: depth,
          maxPages,
          origin: url,
        });
      } finally {
        await crawlContext.close();
      }
    }

    if (urls.length === 0) {
      log.error("No pages found to audit.");
      await browser.close();
      return 2;
    }

    // Enforce max pages
    if (urls.length > maxPages) {
      log.warn(`Limiting to ${maxPages} pages (found ${urls.length})`);
      urls = urls.slice(0, maxPages);
    }

    // --- Phase 2: Audit ---
    log.info(`Phase 2: Auditing ${urls.length} pages (concurrency: ${concurrency})...`);
    const results = [];
    const chunks = [];
    for (let i = 0; i < urls.length; i += concurrency) {
      chunks.push(urls.slice(i, i + concurrency));
    }

    let completed = 0;
    const spinner = log.startSpinner(`Auditing 0/${urls.length} pages`);

    for (const chunk of chunks) {
      const promises = chunk.map(async (pageUrl) => {
        const context = await browser.newContext();
        const page = await context.newPage();
        try {
          const result = await auditPageImpl(page, pageUrl, {
            level,
            timeout,
            screenshots,
            outputDir,
            viewport,
          });

          if (screenshots) {
            await captureScreenshotsImpl(page, result, outputDir);
          }

          return result;
        } catch (err) {
          log.warn(`Failed to audit ${pageUrl}: ${err.message}`);
          return {
            url: pageUrl,
            timestamp: new Date().toISOString(),
            pageTitle: "Error",
            loadTimeMs: 0,
            screenshotPath: null,
            violations: [],
            error: err.message,
          };
        } finally {
          await context.close();
        }
      });

      const chunkResults = await Promise.all(promises);
      results.push(...chunkResults);
      completed += chunkResults.length;
      spinner.text = `Auditing ${completed}/${urls.length} pages`;
    }

    log.stopSpinner();
    log.success(`Audited ${results.length} pages`);

    // --- Phase 3: Report ---
    log.info("Phase 3: Generating report...");
    await mkdir(outputDir, { recursive: true });

    if (format === "html" || format === "both") {
      const html = await generateHtmlReportImpl(results, outputDir, level);
      const htmlPath = path.join(outputDir, "report.html");
      await writeFile(htmlPath, html, "utf-8");
      log.success(`HTML report: ${htmlPath}`);
    }

    if (format === "json" || format === "both") {
      const json = generateJsonReportImpl(results);
      const jsonPath = path.join(outputDir, "report.json");
      await writeFile(jsonPath, json, "utf-8");
      log.success(`JSON report: ${jsonPath}`);
    }

    // Summary
    const totalViolations = results.reduce((sum, r) => sum + r.violations.length, 0);
    const pagesWithIssues = results.filter((r) => r.violations.length > 0).length;

    log.blank();
    log.info(`Summary: ${totalViolations} violations across ${pagesWithIssues}/${results.length} pages`);

    await browser.close();

    return totalViolations > 0 ? 1 : 0;
  } catch (err) {
    log.stopSpinner();
    if (browser) {
      await browser.close();
    }
    log.error(`Pipeline failed: ${err.message}`);
    log.debug(err.stack);
    return 2;
  }
}
