#!/usr/bin/env node
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

const [distArg = "client/dist", sourceArg = "client/src"] = process.argv.slice(2);
const distRoot = path.resolve(distArg);
const sourceRoot = path.resolve(sourceArg);
const failures = [];
const scanned = { sourceFiles: 0, bundleFiles: 0 };

async function walk(root) {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

const privateViteName = /\bVITE_[A-Z0-9_]*(?:SECRET|PRIVATE|SERVICE_ROLE|ACCESS_TOKEN|API_KEY|WEBHOOK_SECRET)[A-Z0-9_]*\b/i;
const secretPatterns = [
  ["Supabase server secret key", /\bsb_secret_[A-Za-z0-9_-]{12,}/],
  ["OpenAI/Stripe-style secret", /\b(?:sk_live_|sk_test_|sk-proj-)[A-Za-z0-9_-]{12,}/],
  ["webhook signing secret", /\bwhsec_[A-Za-z0-9]{12,}/],
  ["Resend API key", /\bre_[A-Za-z0-9_]{16,}/],
  ["GitHub personal access token", /\bgh[pousr]_[A-Za-z0-9]{20,}/],
  ["AWS access key ID", /\bAKIA[0-9A-Z]{16}\b/],
  ["private key material", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
];

try {
  const sourceFiles = await walk(sourceRoot);
  for (const file of sourceFiles.filter((name) => /\.(?:ts|tsx|js|jsx|mjs)$/.test(name))) {
    scanned.sourceFiles++;
    const content = await readFile(file, "utf8");
    if (privateViteName.test(content)) failures.push(`Private-looking Vite variable name in ${path.relative(process.cwd(), file)}`);
  }

  const bundleFiles = await walk(distRoot);
  for (const file of bundleFiles) {
    const relative = path.relative(distRoot, file);
    if (file.endsWith(".map")) failures.push(`Production source map present: ${relative}`);
    if (!/\.(?:js|mjs|cjs|html|json|css|txt)$/.test(file)) continue;
    scanned.bundleFiles++;
    const content = await readFile(file, "utf8");
    for (const [label, pattern] of secretPatterns) {
      if (pattern.test(content)) failures.push(`${label} pattern found in production asset: ${relative}`);
    }
    for (const match of content.matchAll(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g)) {
      try {
        const payload = JSON.parse(Buffer.from(match[0].split(".")[1], "base64url").toString("utf8"));
        if (payload.role === "service_role") {
          failures.push(`Supabase service-role JWT found in production asset: ${relative}`);
          break;
        }
      } catch { /* Ignore non-JWT strings that only resemble a JWT. */ }
    }
  }
} catch (error) {
  console.error(`[frontend-security] Unable to inspect build/source directory: ${error.message}`);
  process.exit(2);
}

if (failures.length) {
  console.error("[frontend-security] FAILED");
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log(`[frontend-security] PASS: inspected ${scanned.sourceFiles} source files and ${scanned.bundleFiles} production assets; no private Vite variable names, known secret patterns, service-role JWTs, or source maps found.`);
