import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateJsonReport } from "../src/reporter/json-reporter.js";

function makeViolation(impact) {
  return { id: "rule", impact, description: "desc", helpUrl: "https://example.com", wcagTags: ["wcag2aa"], nodes: [] };
}

describe("generateJsonReport schema", () => {
  it("emits summary and pages with totals matching the results", () => {
    const results = [
      {
        url: "https://example.com",
        timestamp: "2026-03-31T00:00:00.000Z",
        pageTitle: "Home",
        loadTimeMs: 100,
        screenshotPath: null,
        violations: [makeViolation("critical"), makeViolation("moderate"), makeViolation("minor")],
      },
      {
        url: "https://example.com/other",
        timestamp: "2026-03-31T00:00:01.000Z",
        pageTitle: "Other",
        loadTimeMs: 50,
        screenshotPath: "/tmp/other.png",
        violations: [makeViolation("serious"), makeViolation("serious")],
      },
      {
        url: "https://example.com/clean",
        timestamp: "2026-03-31T00:00:02.000Z",
        pageTitle: "Clean",
        loadTimeMs: 25,
        screenshotPath: null,
        violations: [],
      },
    ];

    const parsed = JSON.parse(generateJsonReport(results));

    assert.deepEqual(parsed.summary, {
      totalPages: 3,
      totalViolations: 5,
      pagesWithViolations: 2,
      bySeverity: { critical: 1, serious: 2, moderate: 1, minor: 1 },
    });
    assert.deepEqual(parsed.pages, results);
    assert.equal(parsed.pages[1].violations.length, 2);
    assert.equal(parsed.pages[2].violations.length, 0);
  });

  it("handles empty results and unknown impact values", () => {
    const parsed = JSON.parse(generateJsonReport([]));
    assert.deepEqual(parsed, {
      summary: {
        totalPages: 0,
        totalViolations: 0,
        pagesWithViolations: 0,
        bySeverity: { critical: 0, serious: 0, moderate: 0, minor: 0 },
      },
      pages: [],
    });

    const withUnknown = [
      {
        url: "https://example.com",
        violations: [{ ...makeViolation("critical"), impact: "unknown" }],
      },
    ];
    const parsedUnknown = JSON.parse(generateJsonReport(withUnknown));
    assert.equal(parsedUnknown.summary.totalViolations, 1);
    assert.deepEqual(parsedUnknown.summary.bySeverity, {
      critical: 0,
      serious: 0,
      moderate: 0,
      minor: 0,
    });
  });

  it("includes error page records in pages but not as violations", () => {
    const results = [
      {
        url: "https://example.com/broken",
        timestamp: "2026-03-31T00:00:00.000Z",
        pageTitle: "Error",
        loadTimeMs: 0,
        screenshotPath: null,
        violations: [],
        error: "boom",
      },
    ];
    const parsed = JSON.parse(generateJsonReport(results));
    assert.equal(parsed.summary.totalPages, 1);
    assert.equal(parsed.summary.pagesWithViolations, 0);
    assert.equal(parsed.pages[0].error, "boom");
  });
});
