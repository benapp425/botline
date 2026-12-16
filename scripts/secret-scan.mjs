import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

const rules = [
  { name: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "cloud token", re: /\b(?:AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/ },
  { name: "bot credential", re: /\b(?:bl|ok|inv)_[A-Za-z0-9_-]{20,}\b/ },
  { name: "sender secret", re: /\bwhsec_[A-Za-z0-9_-]{16,}\b/ },
  { name: "database password", re: /\b(?:postgres|postgresql):\/\/[^/\s:@]+:[^@\s/]+@/i },
];

const hits = [];
for (const file of files) {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  const lines = text.split(/\n/);
  lines.forEach((line, index) => {
    for (const rule of rules) {
      if (rule.re.test(line)) hits.push(`${file}:${index + 1} ${rule.name}`);
    }
  });
}

if (hits.length) {
  console.error(hits.join("\n"));
  process.exit(1);
}
console.log(`secret scan ok (${files.length} files)`);
