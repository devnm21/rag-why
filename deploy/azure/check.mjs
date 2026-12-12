#!/usr/bin/env node
/**
 * Static policy checker for deploy/azure ARM JSON (from az bicep build).
 * Prints pass/fail only — never parameter values.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const dir = dirname(fileURLToPath(import.meta.url));
const jsonPath = join(dir, 'main.json');

let template;
try {
  template = JSON.parse(readFileSync(jsonPath, 'utf8'));
} catch {
  console.error('FAIL: could not read main.json (run az bicep build first)');
  process.exit(1);
}

function collectResources(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node.resources)) {
    for (const r of node.resources) {
      out.push(r);
      collectResources(r, out);
    }
  }
  if (node.properties?.template?.resources) {
    collectResources(node.properties.template, out);
  }
  for (const v of Object.values(node)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && v !== node.resources) {
      if (v.resources) collectResources(v, out);
    }
  }
}

const resources = [];
collectResources(template, resources);

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

function pass(msg) {
  console.log(`PASS: ${msg}`);
}

const forbiddenTypes = [
  'Microsoft.Storage/storageAccounts',
  'Microsoft.CognitiveServices/',
  'Microsoft.Network/natGateways',
  'Microsoft.Network/publicIPAddresses',
  'Microsoft.Network/applicationGateways',
  'Microsoft.Cdn/',
  'Microsoft.KeyVault/vaults',
  'Microsoft.OperationalInsights/workspaces',
];

for (const r of resources) {
  const type = r.type ?? '';
  for (const f of forbiddenTypes) {
    if (type === f || (f.endsWith('/') && type.startsWith(f))) {
      fail(`forbidden resource type ${type}`);
    }
  }
  const raw = JSON.stringify(r).toLowerCase();
  if (raw.includes('deleteretentionpolicy')) fail('deleteRetentionPolicy present');
  if (raw.includes('softdelete')) fail('softDelete present');
  if (raw.includes('blobservices') && raw.includes('retention')) {
    fail('blobServices retention present');
  }
}

function walk(obj, fn) {
  if (obj && typeof obj === 'object') {
    fn(obj);
    for (const v of Object.values(obj)) walk(v, fn);
  }
}

const containerApps = resources.filter((r) => r.type === 'Microsoft.App/containerApps');
const jobs = resources.filter((r) => r.type === 'Microsoft.App/jobs');
const environments = resources.filter((r) => r.type === 'Microsoft.App/managedEnvironments');
const postgresServers = resources.filter(
  (r) => r.type === 'Microsoft.DBforPostgreSQL/flexibleServers',
);

if (containerApps.length !== 4) fail(`expected 4 container apps, found ${containerApps.length}`);
if (jobs.length !== 1) fail(`expected 1 job, found ${jobs.length}`);

for (const env of environments) {
  const props = env.properties ?? {};
  if (props.vnetConfiguration?.internal !== false) {
    fail('managed environment internal must be literal false');
  }
  if (props.publicNetworkAccess !== 'Enabled') {
    fail('managed environment publicNetworkAccess must be Enabled');
  }
  if (props.appLogsConfiguration?.destination !== 'none') {
    fail('managed environment logs destination must be none');
  }
  if (props.ingressConfiguration !== undefined) {
    fail('managed environment must use default ingress');
  }
  if (props.zoneRedundant !== false) fail('managed environment zoneRedundant must be false');
}

for (const app of containerApps) {
  const ingress = app.properties?.configuration?.ingress;
  const name = app.name ?? '';
  const containers = app.properties?.template?.containers ?? [];
  const scale = app.properties?.template?.scale ?? {};

  const cmdStrings = containers.map((c) => (c.command ?? []).join(' '));
  const isApi = cmdStrings.some((s) => s.includes('server.js'));
  const isWeb =
    ingress?.targetPort === 3000 && ingress?.external === true;
  const isBlob = cmdStrings.some((s) => s.includes('blob-worker.js'));
  const isIngest = cmdStrings.some(
    (s) => s.includes('dist/src/worker.js') || (s.includes('worker.js') && !s.includes('blob-worker')),
  );

  if (app.properties?.workloadProfileName !== 'Consumption') {
    fail('container app workloadProfileName must be Consumption');
  }

  if (isApi) {
    if (ingress?.external !== false) fail('API ingress external must be false');
    if (ingress?.targetPort !== 4000) fail('API ingress targetPort must be 4000');
    if (ingress?.allowInsecure !== true) fail('API ingress allowInsecure must be true');
    if (scale.minReplicas !== 1) fail('API minReplicas must be 1');
    assertHttpProbe(containers, '/api/health', 4000, 'API');
    assertResources(containers, 0.5, '1Gi', 'API');
  } else if (isWeb || name.includes('web')) {
    if (ingress?.external !== true) fail('web ingress external must be true');
    if (ingress?.targetPort !== 3000) fail('web ingress targetPort must be 3000');
    if (ingress?.allowInsecure !== false) fail('web ingress allowInsecure must be false');
    assertHttpProbe(containers, '/sign-in', 3000, 'web');
    assertResources(containers, 0.5, '1Gi', 'web');
  } else if (isIngest || isBlob) {
    if (ingress !== undefined && ingress !== null) {
      fail('worker container app must not define ingress');
    }
    if (scale.minReplicas !== 0) fail('worker minReplicas must be 0');
    if (scale.maxReplicas !== (isIngest ? 2 : 1)) fail('worker replica cap must be 2 for ingest and 1 for purge');
    assertResources(containers, 1, '2Gi', 'worker');
    const rules = scale.rules ?? [];
    const queueRules = rules.filter((r) => r.azureQueue);
    if (queueRules.length < 1) fail('worker must have azureQueue scale rule');
    for (const rule of queueRules) {
      const aq = rule.azureQueue;
      if (!aq.identity) fail('azureQueue rule must set identity');
      if (aq.auth && aq.auth.length > 0) {
        fail('azureQueue rule must not use connection secretRef auth');
      }
    }
  }
}

function assertHttpProbe(containers, path, port, label) {
  const probes = containers.flatMap((c) => c.probes ?? []);
  const match = probes.some(
    (probe) => probe.httpGet?.path === path && probe.httpGet?.port === port,
  );
  if (!match) fail(`${label} must probe ${path} on port ${port}`);
}

function assertResources(containers, cpu, memory, label) {
  const armCpu = Number.isInteger(cpu) ? cpu : `[json('${cpu}')]`;
  for (const container of containers) {
    const resources = container.resources ?? {};
    if (resources.cpu !== cpu && resources.cpu !== armCpu) {
      fail(`${label} cpu must be numeric ${cpu}`);
    }
    if (resources.memory !== memory) fail(`${label} memory must be ${memory}`);
  }
}

for (const job of jobs) {
  if (job.properties?.workloadProfileName !== 'Consumption') {
    fail('migrate job workloadProfileName must be Consumption');
  }
  const cfg = job.properties?.configuration ?? {};
  if (cfg.triggerType !== 'Manual') fail('migrate job triggerType must be Manual');
  if (cfg.replicaRetryLimit !== 0) fail('migrate job replicaRetryLimit must be 0');
  const containers = job.properties?.template?.containers ?? [];
  assertResources(containers, 0.5, '1Gi', 'migrate job');
  for (const c of containers) {
    const cmd = c.command ?? [];
    if (cmd.length !== 2 || cmd[0] !== 'node' || cmd[1] !== 'dist/src/db/migrate.js') {
      fail('migrate job command must be node dist/src/db/migrate.js only');
    }
  }
}

for (const pg of postgresServers) {
  if (pg.properties?.version !== '16') fail('postgres version must be 16');
  if (pg.properties?.highAvailability?.mode !== 'Disabled') {
    fail('postgres HA must be Disabled');
  }
}

let extensionsOk = false;
let sslOk = false;
for (const r of resources) {
  if (r.type === 'Microsoft.DBforPostgreSQL/flexibleServers/configurations') {
    const configName = String(r.name ?? '');
  if (
      (configName.includes('azure.extensions') || configName === 'azure.extensions') &&
      r.properties?.value === 'vector'
    ) {
      extensionsOk = true;
    }
    if (
      (configName.includes('require_secure_transport') ||
        configName === 'require_secure_transport') &&
      r.properties?.value === 'ON'
    ) {
      sslOk = true;
    }
  }
}
if (postgresServers.length > 0) {
  if (!extensionsOk) fail('postgres azure.extensions must be vector');
  if (!sslOk) fail('postgres require_secure_transport must be ON');
}

walk(template, (node) => {
  if (typeof node.image === 'string') {
    const img = node.image;
    if (img.includes('@sha256:')) {
      if (!/^[^@]+@sha256:[a-f0-9]{64}$/i.test(img) && img.includes('[')) {
        // parameter reference — checked separately
      } else if (!img.includes('[') && !/^[^:]+@sha256:[a-f0-9]{64}$/i.test(img)) {
        fail(`image not digest-pinned: ${img.slice(0, 40)}...`);
      }
    } else if (!img.includes('[') && img.includes(':')) {
      fail('container image must use digest pin, not tag');
    }
  }
});

const compiled = readFileSync(jsonPath, 'utf8');
if (compiled.includes("parameters('apiSecretDefs')")) {
  fail('secret values must not cross a module boundary as an array parameter');
}
if (!compiled.includes('7f951dda-4ed3-4680-a7ca-43fe172d538d')) {
  fail('AcrPull role definition id missing');
}
if (!compiled.includes('974c5e8b-45b9-4653-ba55-5f855dd0fb88')) {
  fail('Storage Queue Data Contributor role definition id missing');
}
if (
  !compiled.includes(
    "and(empty(parameters('existingPostgresResourceId')), variables('createNetwork'))",
  )
) {
  fail('private Postgres must be created only together with the new network');
}
if (!compiled.includes('"lifecycle": "None"')) fail('identity lifecycle must be None');
if (compiled.includes('"lifecycle": "All"') || compiled.includes('"lifecycle": "Main"')) {
  fail('managed identity must stay unavailable to the container process');
}

const parameterBags = [];
function collectParameterBags(node) {
  if (!node || typeof node !== 'object') return;
  if (!Array.isArray(node) && node.parameters && node.parameters.databaseUrl?.type) {
    parameterBags.push(node.parameters);
  }
  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') collectParameterBags(value);
  }
}
collectParameterBags(template);
const databaseUrlBags = parameterBags.filter((bag) => bag.databaseUrl);
if (databaseUrlBags.length < 2) {
  fail('databaseUrl must be declared on the root template and the apps module');
}
for (const bag of parameterBags) {
  for (const name of [
    'databaseUrl',
    'betterAuthSecret',
    'storageConnectionString',
    'azureOpenAiApiKey',
    'postgresAdminPassword',
  ]) {
    if (bag[name] && bag[name].type !== 'securestring') {
      fail(`${name} must be a secureString parameter`);
    }
  }
}

const example = JSON.parse(readFileSync(join(dir, 'parameters.example.json'), 'utf8'));
const exampleParams = example.parameters ?? {};
function exampleValue(name) {
  return exampleParams[name]?.value;
}
const digestPin = /^[^@\s]+@sha256:[a-f0-9]{64}$/;
if (!digestPin.test(String(exampleValue('apiImage') ?? ''))) fail('example apiImage must be digest-pinned');
if (!digestPin.test(String(exampleValue('webImage') ?? ''))) fail('example webImage must be digest-pinned');
for (const name of [
  'postgresAdminPassword',
  'betterAuthSecret',
  'storageConnectionString',
  'azureOpenAiApiKey',
  'databaseUrl',
]) {
  if (exampleValue(name) !== 'EXAMPLE_NOT_A_SECRET') {
    fail('example secret parameters must use the placeholder');
  }
}
const exampleText = JSON.stringify(example);
if (!exampleText.includes('00000000-0000-0000-0000-000000000000')) {
  fail('example resource ids must use the zero subscription');
}
if (exampleText.toLowerCase().includes('accountkey=')) fail('example file must not contain an account key');
if (exampleText.includes('Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq')) {
  fail('example file must not contain the Azurite account key');
}
if (exampleValue('location') !== 'centralus') fail('example location must be centralus');
if (exampleValue('includeApps') !== false) fail('example includeApps must be false');

for (const param of ['apiImage', 'webImage']) {
  const p = template.parameters?.[param];
  if (p && typeof p.defaultValue === 'string' && p.defaultValue.includes(':') && !p.defaultValue.includes('@sha256:')) {
    fail(`${param} default must be digest-pinned`);
  }
}

pass('forbidden resources and retention policies absent');
pass('environment, ingress, workers, job, postgres, and image policy checks');
