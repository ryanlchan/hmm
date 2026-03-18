#!/usr/bin/env node

const fs = require('fs');

const baseUrl = process.argv[2];
const preloadFile = process.argv[3];

if (!baseUrl || !preloadFile) {
  console.error('Usage: build-web-url.js <base-url> <preload-file>');
  process.exit(1);
}

const text = fs.readFileSync(preloadFile, 'utf8');
const url = new URL(baseUrl);
url.hash = new URLSearchParams({ text }).toString();
process.stdout.write(url.toString());
