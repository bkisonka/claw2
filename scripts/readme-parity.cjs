#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

/**
 * README parity guard (CI): README.md and README.ru.md are paired — content
 * edits must land in both languages. Heading texts are translations and
 * legitimately differ; the structure must not. This check compares the
 * heading count and the exact sequence of heading levels (h1/h2/h3…), so a
 * section added to one language without the other turns the check red at
 * the first divergent position.
 *
 * Run: node scripts/readme-parity.cjs
 */
const fs = require("node:fs");
const join = require("node:path").join;

function headingLevels(file) {
  const out = [];
  for (const line of fs.readFileSync(file, "utf-8").split("\n")) {
    // ATX headings only (the READMEs use them exclusively); fenced code is
    // not stripped deliberately: no README keeps a `# …` line inside a fence.
    const match = /^(#{1,6})\s/.exec(line);
    if (match) out.push(match[1].length);
  }
  return out;
}

const root = join(__dirname, "..");
const en = headingLevels(join(root, "README.md"));
const ru = headingLevels(join(root, "README.ru.md"));

if (en.length !== ru.length) {
  console.error(
    `readme-parity: heading count differs — README.md has ${en.length}, README.ru.md has ${ru.length}; a section exists in one language only`
  );
  process.exit(1);
}
for (let i = 0; i < en.length; i++) {
  if (en[i] !== ru[i]) {
    console.error(
      `readme-parity: heading #${i + 1} level differs — README.md has h${en[i]}, README.ru.md has h${ru[i]}; the section structure diverged`
    );
    process.exit(1);
  }
}
console.log(`readme-parity: ok (${en.length} headings, en/ru structure in sync)`);
