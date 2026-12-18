// End-to-end: CLI against the fake API. Asserts secrets never leak without --show-values.
import { start } from './fake-api.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const srv = await start();
const env = { ...process.env, SUPABASE_API_URL: `http://127.0.0.1:${srv.address().port}`, SUPABASE_ACCESS_TOKEN: 'test-token', HOME: '/nonexistent' };
const run = async (...a) => (await promisify(execFile)('node', ['cli.mjs', ...a], { env, encoding: 'utf8' })).stdout;
const out = new URL('./out/', import.meta.url).pathname;
const all = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? (f === '.terraform' ? [] : all(join(dir, f))) : [join(dir, f)]));
const NEVER = ['FAKE0secret0value0for0tests', 'hunter2', 'FAKE0google0secret', 'FAKE0smtp0pass', 'FAKE0jwt0secret', 'FAKE0service0role0key', 'FAKE0hook0secret', 'You have been invited'];
rmSync(out, { recursive: true, force: true });
try {
  assert.match(await run('projects'), /abcdefghijklmnopqrst\s+shop\s+\(acmeorgslug\)/);
  await run('export', 'shop', '--out', out + 'plain');
  const files = all(out + 'plain');
  for (const f of files) {
    const c = readFileSync(f, 'utf8');
    for (const s of [...NEVER, 'FAKE0anon0key', 'FAKE0publishable0key', 'FAKE0branch0anon']) assert.ok(!c.includes(s), `${s} leaked into ${f}`);
  }
  const md = readFileSync(out + 'plain/inventory.md', 'utf8');
  const json = JSON.parse(readFileSync(out + 'plain/inventory.json', 'utf8'));
  const compose = readFileSync(out + 'plain/docker-compose.production.yml', 'utf8');
  assert.equal(json.format, 'moveinfra.inventory/v1');
  assert.deepEqual(json.environments.map((e) => e.name), ['production', 'staging']);
  const prod = json.environments[0];
  assert.deepEqual(prod.services.map((s) => `${s.name}:${s.kind}`), ['database:postgres', 'api:other', 'auth:auth', 'storage:object-storage', 'stripe-webhook:function', 'nightly-digest:function']);
  const db = prod.services[0];
  assert.equal(db.managed, true);
  assert.equal(db.plan, 'small');
  assert.equal(db.suggestedImage, 'supabase/postgres:15.8.1.085');
  assert.equal(prod.sharedVariables.SUPABASE_URL, 'https://abcdefghijklmnopqrst.supabase.co');
  assert.equal(prod.sharedVariables.SUPABASE_ANON_KEY, '••••');
  assert.ok(!('SUPABASE_URL' in prod.services[4].variables), 'platform SUPABASE_* secrets skipped');
  assert.equal(prod.services[4].variables.STRIPE_SECRET_KEY, '${{shared.STRIPE_SECRET_KEY}}');
  assert.match(md, /PostgreSQL database \(managed by Supabase\), small/);
  assert.match(md, /api\.acme\.shop/);
  assert.match(md, /1536 of 8192 MB/);
  assert.match(md, /avatars \| - \| public; size not in the API/);
  assert.match(md, /Sign-in methods enabled: email, google/);
  assert.match(md, /JWT check off \(public endpoint\)/);
  assert.match(md, /SSL enforcement: on/);
  assert.match(md, /Network restrictions: only 203\.0\.113\.0\/24/);
  assert.match(md, /supabase\.com\/docs\/guides\/self-hosting\/docker/);
  assert.match(md, /Branches: staging \(git staging\), persistent/);
  assert.match(compose, /image: supabase\/postgres:15\.8\.1\.085/);
  assert.match(compose, /image: supabase\/gotrue/);
  assert.match(compose, /PGRST_DB_URI: postgresql:\/\/postgres:\$\{POSTGRES_PASSWORD\}@database:5432\/postgres/);
  assert.match(compose, /STRIPE_SECRET_KEY: \$\{STRIPE_SECRET_KEY\}/);
  const dotenv = readFileSync(out + 'plain/.env.example.production', 'utf8');
  for (const k of ['POSTGRES_PASSWORD', 'STRIPE_SECRET_KEY', 'ADMIN']) assert.match(dotenv, new RegExp('^' + k + '=$', 'm'));
  assert.ok(files.some((f) => f.endsWith('docker-compose.staging.yml')), 'branch gets its own compose file');

  // --env and --show-values
  await run('export', 'abcdefghijklmnopqrst', '--env', 'production', '--out', out + 'values', '--show-values');
  const vjson = readFileSync(out + 'values/inventory.json', 'utf8');
  assert.ok(vjson.includes('FAKE0anon0key0for0tests'), '--show-values should include the anon key');
  assert.ok(vjson.includes('FAKE0publishable0key'), '--show-values should include the publishable key');
  assert.deepEqual(JSON.parse(vjson).environments.map((e) => e.name), ['production'], '--env production leaves the branch out');
  for (const f of all(out + 'values')) for (const s of NEVER) assert.ok(!readFileSync(f, 'utf8').includes(s), `${s} must never be exported, found in ${f}`);

  // Terraform
  const tfDir = out + 'plain/terraform/';
  const tf = ['versions.tf', 'main.tf', 'imports.tf', 'variables.tf'].map((f) => readFileSync(tfDir + f, 'utf8')).join('\n');
  assert.match(tf, /source\s+= "supabase\/supabase"/);
  assert.match(tf, /resource "supabase_project" "shop"/);
  assert.match(tf, /organization_id\s+= "acmeorgslug"/);
  assert.match(tf, /instance_size\s+= "small"/);
  assert.match(tf, /database_password\s+= var\.database_password/);
  assert.match(tf, /ignore_changes = \[database_password\]/);
  assert.match(tf, /resource "supabase_settings" "shop"/);
  assert.match(tf, /site_url\s+= "https:\/\/acme\.shop"/);
  assert.match(tf, /ssl_enforcement = true/);
  assert.match(tf, /"203\.0\.113\.0\/24"/);
  assert.match(tf, /resource "supabase_edge_function" "fn_stripe_webhook"/);
  assert.match(tf, /entrypoint\s+= "\$\{path\.module\}\/supabase\/functions\/stripe-webhook\/index\.ts"/);
  assert.match(tf, /import_map\s+= "\$\{path\.module\}\/supabase\/functions\/stripe-webhook\/deno\.json"/);
  assert.match(tf, /resource "supabase_edge_function_secrets" "shop"/);
  assert.match(tf, /var\.secret_stripe_secret_key/);
  assert.match(tf, /resource "supabase_branch" "branch_staging"/);
  assert.match(tf, /to = supabase_project\.shop\n\s+id = "abcdefghijklmnopqrst"/);
  assert.match(tf, /to = supabase_settings\.shop\n\s+id = "abcdefghijklmnopqrst"/);
  assert.match(tf, /to = supabase_edge_function\.fn_stripe_webhook\n\s+id = "abcdefghijklmnopqrst\/stripe-webhook"/);
  assert.match(tf, /to = supabase_edge_function_secrets\.shop\n\s+id = "abcdefghijklmnopqrst"/);
  assert.match(tf, /to = supabase_branch\.branch_staging\n\s+id = "abcdefghijklmnopqrst\/7f0c7e3a-1111-4222-8333-944455556666"/);
  assert.ok(!/smtp_user|external_google_secret|jwt_secret/.test(tf), 'secret auth fields stay out of settings');
  assert.match(readFileSync(tfDir + 'NOTES.md', 'utf8'), /Storage buckets/);
  let tfBin = true;
  try { await promisify(execFile)('terraform', ['version']); } catch { tfBin = false; }
  if (tfBin && !process.env.SKIP_TF_VALIDATE) {
    await promisify(execFile)('terraform', ['init', '-backend=false', '-input=false'], { cwd: tfDir });
    const v = await promisify(execFile)('terraform', ['validate', '-json'], { cwd: tfDir }).catch((e) => e);
    assert.equal(JSON.parse(v.stdout).valid, true, v.stdout);
    console.log('terraform validate: ok');
  } else console.log('terraform not installed: validate skipped');
  console.log('all checks passed');
} finally {
  srv.close();
}
