#!/usr/bin/env node
// Stamps one SemVer-safe release version into VERSION, f50d/Cargo.toml,
// f50d/Cargo.lock, and f50-web/package.json (matching one-node/app/scripts/update-version.mjs).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const version = process.argv[2]?.trim() ?? "";

if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
  fail(
    `Usage: update-version.mjs <major.minor.patch>, got: ${version || "<empty>"}`,
  );
}

const crates = [
  "f50-core",
  "f50-ubus",
  "f50-platform",
  "f50-at",
  "f50-modem",
  "f50-data",
  "f50-sms",
  "f50-net",
  "f50-system",
  "f50-hw",
  "f50-proxy",
  "f50-capture",
  "f50-assist",
  "f50-api",
  "f50d",
];

fs.writeFileSync(path.join(rootDir, "VERSION"), `${version}\n`);
console.log(`Updated VERSION to ${version}`);

update("f50d/Cargo.toml", (text) =>
  replaceOnce(
    text,
    /(^\[workspace\.package\]\r?\n(?:(?!\[).*\r?\n)*?version\s*=\s*)"[^"]*"/m,
  ),
);

update("f50d/Cargo.lock", (text) => {
  let next = text;
  for (const crate of crates) {
    next = replaceOnce(
      next,
      new RegExp(`(^name = "${crate}"\\r?\\nversion = )"[^"]*"`, "m"),
      crate,
    );
  }
  return next;
});

update("f50-web/package.json", (text) => {
  const json = JSON.parse(text);
  json.version = version;
  return `${JSON.stringify(json, null, 2)}\n`;
});

function update(file, rewrite) {
  const filePath = path.join(rootDir, file);
  fs.writeFileSync(filePath, rewrite(fs.readFileSync(filePath, "utf8")));
  console.log(`Updated ${file} to ${version}`);
}

function replaceOnce(text, pattern, label = pattern.toString()) {
  if (!pattern.test(text)) {
    fail(`No version found for ${label}`);
  }
  return text.replace(pattern, `$1"${version}"`);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
