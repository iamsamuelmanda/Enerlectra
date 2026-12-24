#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const allowedAdvisory = "https://github.com/advisories/GHSA-fc5q-39xc-vjpf";
const workspaces = [
  { name: "root", cwd: "." },
  { name: "client", cwd: "client" },
  { name: "enerlectra-core", cwd: "enerlectra-core" },
];

let failed = false;

for (const workspace of workspaces) {
  const result = spawnSync("npm", ["audit", "--json"], {
    cwd: workspace.cwd,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });

  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    console.error(`[security-audit] ${workspace.name}: npm audit did not return valid JSON.`);
    if (result.stderr) console.error(result.stderr.trim());
    failed = true;
    continue;
  }

  const vulnerabilities = Object.entries(report.vulnerabilities ?? {});
  const unapproved = [];
  const accepted = [];

  const memo = new Map();
  const onlyKnownPicomatchAdvisory = (name, visiting = new Set()) => {
    if (memo.has(name)) return memo.get(name);
    if (visiting.has(name)) return false;
    const vulnerability = report.vulnerabilities?.[name];
    if (!vulnerability || !Array.isArray(vulnerability.via) || vulnerability.via.length === 0) return false;
    const nextVisiting = new Set(visiting);
    nextVisiting.add(name);
    const acceptedPath = vulnerability.via.every((item) => {
      if (typeof item === "string") {
        return onlyKnownPicomatchAdvisory(item, nextVisiting);
      }
      return item?.url === allowedAdvisory;
    });
    memo.set(name, acceptedPath);
    return acceptedPath;
  };

  for (const [name, vulnerability] of vulnerabilities) {
    if (onlyKnownPicomatchAdvisory(name)) {
      accepted.push({ name, severity: vulnerability.severity });
    } else {
      unapproved.push({
        name,
        severity: vulnerability.severity,
        via: (vulnerability.via ?? []).map((item) =>
          typeof item === "string" ? item : item?.url ?? item?.title ?? "unknown"
        ),
      });
    }
  }

  if (accepted.length) {
    console.warn(
      `[security-audit] ${workspace.name}: accepted only the documented upstream-unpatched GHSA-fc5q-39xc-vjpf finding affecting picomatch; ${accepted.length} package path(s).`
    );
  }

  if (unapproved.length || result.error) {
    console.error(`[security-audit] ${workspace.name}: unapproved findings or audit execution error.`);
    console.error(JSON.stringify(unapproved, null, 2));
    if (result.error) console.error(result.error.message);
    failed = true;
  } else {
    console.log(`[security-audit] ${workspace.name}: no unapproved advisories.`);
  }
}

if (failed) process.exit(1);
