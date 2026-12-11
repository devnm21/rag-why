#!/usr/bin/env node
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';

const [, , secretsPath, outPath] = process.argv;
if (!secretsPath || !outPath) {
  console.error('usage: deploy-arm-params.mjs <secrets.json> <arm-parameters.out.json>');
  process.exit(1);
}

const secrets = JSON.parse(readFileSync(secretsPath, 'utf8'));

// Base file is the operator parameters path sibling — caller merges via secrets only for secure fields.
const basePath = process.env.RAGWHY_BASE_PARAMS;
if (!basePath) {
  console.error('error: RAGWHY_BASE_PARAMS env must point to operator parameters JSON');
  process.exit(1);
}

const root = JSON.parse(readFileSync(basePath, 'utf8'));
const parameters = { ...(root.parameters ?? {}) };

parameters.postgresAdminPassword = { value: secrets.postgresAdminPassword };
parameters.betterAuthSecret = { value: secrets.betterAuthSecret };
parameters.storageConnectionString = { value: secrets.storageConnectionString };
parameters.azureOpenAiApiKey = { value: secrets.azureOpenAiApiKey };
parameters.databaseUrl = { value: secrets.databaseUrl };

delete parameters.postgresHostFqdn;

writeFileSync(
  outPath,
  JSON.stringify({ $schema: root.$schema, contentVersion: root.contentVersion, parameters }, null, 2),
  { mode: 0o600 },
);
chmodSync(outPath, 0o600);