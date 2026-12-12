#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';

const [, , paramsPath, secretsOut] = process.argv;
if (!paramsPath || !secretsOut) {
  console.error('usage: deploy-prepare.mjs <parameters.json> <secrets-out.json>');
  process.exit(1);
}

const root = JSON.parse(readFileSync(paramsPath, 'utf8'));
const p = root.parameters ?? {};

function param(name) {
  const entry = p[name];
  if (!entry || entry.value === undefined) return undefined;
  return entry.value;
}

function encPwd(pwd) {
  return encodeURIComponent(pwd).replace(/[!'()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

const login = param('postgresAdminLogin');
const password = param('postgresAdminPassword');
const host = param('postgresHostFqdn');
let databaseUrl = param('databaseUrl');

const reservedLogins = new Set([
  'admin',
  'administrator',
  'azure_pg_admin',
  'azure_superuser',
  'guest',
  'public',
  'root',
]);
if (typeof login !== 'string' || reservedLogins.has(login.toLowerCase())) {
  console.error('error: postgresAdminLogin is missing or uses a reserved name');
  process.exit(1);
}
if (typeof password !== 'string' || password.length < 8) {
  console.error('error: postgresAdminPassword must be at least 8 characters');
  process.exit(1);
}
const authSecret = param('betterAuthSecret');
if (typeof authSecret !== 'string' || authSecret.length < 32) {
  console.error('error: betterAuthSecret must be at least 32 characters');
  process.exit(1);
}
for (const name of ['storageConnectionString', 'azureOpenAiApiKey']) {
  const value = param(name);
  if (typeof value !== 'string' || value.length === 0) {
    console.error(`error: ${name} is required`);
    process.exit(1);
  }
}
const openAiEndpoint = param('azureOpenAiEndpoint');
if (typeof openAiEndpoint !== 'string' || !openAiEndpoint.startsWith('https://')) {
  console.error('error: azureOpenAiEndpoint must be an https URL');
  process.exit(1);
}
if (param('location') !== 'centralus') {
  console.error('error: location must be centralus');
  process.exit(1);
}
const digestPin = /^[^@\s]+@sha256:[a-f0-9]{64}$/;
for (const name of ['apiImage', 'webImage']) {
  if (!digestPin.test(String(param(name) ?? ''))) {
    console.error(`error: ${name} must be a digest-pinned image`);
    process.exit(1);
  }
}
const existingEnv = String(param('existingManagedEnvironmentId') ?? '');
const existingPg = String(param('existingPostgresResourceId') ?? '');
if (existingEnv && !existingPg) {
  console.error(
    'error: existingManagedEnvironmentId requires existingPostgresResourceId; private Postgres is created only with the new ACA network',
  );
  process.exit(1);
}
for (const [name, marker] of [
  ['acrResourceId', '/providers/Microsoft.ContainerRegistry/registries/'],
  ['storageAccountResourceId', '/providers/Microsoft.Storage/storageAccounts/'],
]) {
  const id = String(param(name) ?? '');
  if (!id.includes(marker)) {
    console.error(`error: ${name} is not a resource id for the expected type`);
    process.exit(1);
  }
}
const storageAccountName = String(param('storageAccountName') ?? '');
const storageId = String(param('storageAccountResourceId') ?? '');
if (!storageId.endsWith(`/storageAccounts/${storageAccountName}`)) {
  console.error('error: storageAccountName must match storageAccountResourceId');
  process.exit(1);
}

if (!databaseUrl || databaseUrl === 'EXAMPLE_NOT_A_SECRET') {
  if (!login || !password || !host) {
    console.error('error: supply databaseUrl or postgresHostFqdn + postgresAdminLogin + postgresAdminPassword');
    process.exit(1);
  }
  databaseUrl = `postgresql://${login}:${encPwd(password)}@${host}:5432/rag_why?sslmode=verify-full`;
}
if (typeof databaseUrl !== 'string' || !URL.canParse(databaseUrl)) {
  console.error('error: databaseUrl must be a valid PostgreSQL URL');
  process.exit(1);
}
const databaseAddress = new URL(databaseUrl);
const tlsModes = databaseAddress.searchParams.getAll('sslmode');
if (!['postgres:', 'postgresql:'].includes(databaseAddress.protocol) || !databaseAddress.hostname) {
  console.error('error: databaseUrl must be a valid PostgreSQL URL with a hostname');
  process.exit(1);
}
if (tlsModes.length !== 1 || tlsModes[0] !== 'verify-full') {
  console.error('error: databaseUrl must use sslmode=verify-full');
  process.exit(1);
}

const secrets = {
  postgresAdminPassword: password,
  betterAuthSecret: param('betterAuthSecret'),
  storageConnectionString: param('storageConnectionString'),
  azureOpenAiApiKey: param('azureOpenAiApiKey'),
  databaseUrl,
};

writeFileSync(secretsOut, JSON.stringify(secrets), { mode: 0o600, flag: 'wx' });
