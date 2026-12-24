#!/usr/bin/env node

// Copies package.json's version into manifest.json (the .mcpb bundle) and
// server.json (the MCP Registry entry), so one `npm version` bumps all three.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const readJson = (file) => JSON.parse(fs.readFileSync(path.join(__dirname, file), 'utf8'));
const writeJson = (file, data) =>
  fs.writeFileSync(path.join(__dirname, file), JSON.stringify(data, null, 2) + '\n');

const { version } = readJson('package.json');

const manifest = readJson('manifest.json');
manifest.version = version;
writeJson('manifest.json', manifest);

// server.json is not shipped in the npm package, so it is optional here.
if (fs.existsSync(path.join(__dirname, 'server.json'))) {
  const server = readJson('server.json');
  server.version = version;
  for (const pkg of server.packages ?? []) pkg.version = version;
  writeJson('server.json', server);
}

console.log(`✅ Synced version to ${version} in manifest.json and server.json`);
