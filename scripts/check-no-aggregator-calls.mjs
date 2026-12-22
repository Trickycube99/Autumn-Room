import fs from "fs";
import path from "path";

const ROOT = process.cwd();
const SCAN_DIRS = ["app", "src", "seed", "scripts"];
const IGNORED_FILES = new Set(["scripts/check-no-aggregator-calls.mjs"]);
const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

// Detect any network call referencing Zomato or Swiggy hostnames/APIs.
const FORBIDDEN_PATTERNS = [
  /fetch\s*\([^)]*(?:zomato|swiggy)/is,
  /axios(?:\.[a-z]+)?\s*\([^)]*(?:zomato|swiggy)/is,
  /new\s+URL\s*\([^)]*(?:zomato|swiggy)/is,
  /https?:\/\/[a-z0-9.-]*(?:zomato|swiggy)\.[a-z]{2,}/i,
];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next" || entry.name === "migrations") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (CODE_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

const violations = [];

for (const relDir of SCAN_DIRS) {
  const files = walk(path.join(ROOT, relDir));
  for (const file of files) {
    const relPath = path.relative(ROOT, file).replaceAll("\\", "/");
    if (IGNORED_FILES.has(relPath)) continue;
    const content = fs.readFileSync(file, "utf8");
    for (const pattern of FORBIDDEN_PATTERNS) {
      const match = content.match(pattern);
      if (match) {
        violations.push({ file: relPath, snippet: match[0].slice(0, 120) });
      }
    }
  }
}

if (violations.length > 0) {
  console.error("ERROR: Found forbidden aggregator domain/API references in repository code:");
  for (const v of violations) {
    console.error(`  - ${v.file}: ${v.snippet}`);
  }
  process.exit(1);
}

console.log("OK: No network calls or URLs to aggregator domains (zomato/swiggy) found.");
