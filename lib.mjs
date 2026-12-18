// Read a Supabase project through the Management API and turn it into an inventory
// you can read, diff, or use as the starting point of a move to another host.
// Read-only: every call below is a GET. Nothing is created, changed or deleted on Supabase.

import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dbImage, ref, block, secret, str, tfName, HIDDEN } from 'paas-export-core';
import { createRequire } from 'node:module';
const VERSION = createRequire(import.meta.url)('./package.json').version;

export const API = (process.env.SUPABASE_API_URL || 'https://api.supabase.com').replace(/\/+$/, '');

// Token lookup, same names as the Supabase CLI:
//   SUPABASE_ACCESS_TOKEN       personal access token (supabase.com/dashboard/account/tokens)
//   ~/.supabase/access-token    written by `supabase login` when no keychain is available
// The CLI usually keeps the token in the macOS keychain; this tool does not read the keychain.
export function token() {
  if (process.env.SUPABASE_ACCESS_TOKEN) return process.env.SUPABASE_ACCESS_TOKEN.trim();
  const f = `${homedir()}/.supabase/access-token`;
  if (existsSync(f)) {
    const t = readFileSync(f, 'utf8').trim();
    if (t) return t;
  }
  throw new Error('No Supabase token. Set SUPABASE_ACCESS_TOKEN (personal access token from supabase.com/dashboard/account/tokens).');
}

export async function get(path) {
  const t = token();
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${t}`, accept: 'application/json', 'user-agent': 'supabase-export' } });
    if (res.status === 429 && attempt < 3) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`Supabase API ${path.replace(/\/projects\/[^/]+/, '/projects/…')}: HTTP ${res.status}${body?.message ? ` ${body.message}` : ''}`);
    return body;
  }
}

export async function listProjects() {
  const ps = await get('/v1/projects');
  return ps.map((p) => ({ id: p.ref, name: p.name, workspace: p.organization_slug || p.organization_id || null, region: p.region, status: p.status }));
}

// Project ref or name. Refs are 20 lowercase letters.
async function resolveProject(idOrName) {
  if (!idOrName) throw new Error('project ref or name is required (list them with the projects command)');
  const ps = await get('/v1/projects');
  const p = ps.find((x) => x.ref === idOrName) || ps.find((x) => x.name === idOrName) || ps.find((x) => x.name?.toLowerCase() === String(idOrName).toLowerCase());
  if (p) return p;
  if (/^[a-z]{20}$/.test(idOrName)) return get(`/v1/projects/${idOrName}`);
  throw new Error(`No project "${idOrName}" visible to this token`);
}

const SECRET_FIELD = /secret|pass|token|_key$|api_key|access_key/i;
// Auth settings worth carrying: no secrets, no e-mail templates.
const AUTH_KEEP = /^(site_url|uri_allow_list|disable_signup|jwt_exp|mailer_autoconfirm|mailer_secure_email_change_enabled|sms_autoconfirm|sms_provider|password_min_length|password_required_characters|password_hibp_enabled|refresh_token_rotation_enabled|security_refresh_token_reuse_interval|sessions_timebox|sessions_inactivity_timeout|sessions_single_per_user|mfa_[a-z_]+_enabled|mfa_max_enrolled_factors|smtp_host|smtp_port|smtp_admin_email|smtp_sender_name|smtp_max_frequency|security_captcha_enabled|security_captcha_provider|saml_enabled|external_[a-z0-9_]+_(enabled|client_id|additional_client_ids|url|email_optional|skip_nonce_check)|external_email_magic_link_disabled)$/;

const mb = (bytes) => (bytes == null ? null : Math.round(Number(bytes) / 1048576));
const fnName = (slug, taken) => (taken.has(slug) ? `function-${slug}` : slug);
const base = (p) => String(p || '').split('/').pop() || null;

// Everything about one project ref (the main project, or a branch, which Supabase runs as its own project).
async function readProject(p, { showValues, notes, label }) {
  const r = p.ref;
  const soft = (path, what, fallback = null) => get(`/v1/projects/${r}${path}`).catch((e) => {
    if (what) notes.push(`${label}: ${what} not readable (${e.message.replace(/^Supabase API [^:]+: /, '')}).`);
    return fallback;
  });
  const [functions, buckets, secrets, auth, postgrest, storageCfg, pgCfg, disk, diskUtil, addons, keys, hostname, vanity, netr, ssl] = await Promise.all([
    soft('/functions', 'edge functions', []),
    soft('/storage/buckets', 'storage buckets', []),
    soft('/secrets', 'edge function secrets', []),
    soft('/config/auth', 'auth settings'),
    soft('/postgrest', 'API (PostgREST) settings'),
    soft('/config/storage', 'storage settings'),
    soft('/config/database/postgres', 'Postgres settings'),
    soft('/config/disk', 'disk size'),
    soft('/config/disk/util', null),
    soft('/billing/addons', 'add-ons (compute size)'),
    soft('/api-keys', 'API keys', []),
    soft('/custom-hostname', null),
    soft('/vanity-subdomain', null),
    soft('/network-restrictions', null),
    soft('/ssl-enforcement', null),
  ]);

  const compute = addons?.selected_addons?.find((a) => a.type === 'compute_instance')?.variant;
  const instanceSize = compute?.id ? String(compute.id).replace(/^ci_/, '') : null;
  const pgVersion = p.database?.version || null;
  const apiHost = `${r}.supabase.co`;
  const custom = hostname?.custom_hostname ? [{ domain: hostname.custom_hostname, port: null, status: hostname.status }] : [];
  const vanityHost = vanity?.status === 'active' && vanity.custom_domain ? (vanity.custom_domain.includes('.') ? vanity.custom_domain : `${vanity.custom_domain}.supabase.co`) : null;
  const cidrs = netr?.config ? [...(netr.config.dbAllowedCidrs || []), ...(netr.config.dbAllowedCidrsV6 || [])] : null;
  const restricted = cidrs && !(cidrs.length === 0 || cidrs.every((c) => c === '0.0.0.0/0' || c === '::/0'));
  const sslOn = ssl?.currentConfig?.database;

  const taken = new Set(['database', 'api', 'auth', 'storage']);
  const svc = (o) => ({
    managed: true, plan: null, suggestedImage: null, status: p.status || null, lastDeployAt: null,
    source: { repo: null, branch: null, image: null, rootDirectory: null, dockerfilePath: null, configFile: null },
    build: { builder: 'Supabase', buildCommand: null },
    run: { startCommand: null, preDeployCommand: null, cronSchedule: null, replicas: 1, region: p.region || null, sleepWhenIdle: false, healthcheckPath: null, restart: null, restartMaxRetries: null },
    domains: { platform: [], custom: [], tcp: [] }, volumes: [], variables: {}, notes: [], fromTemplate: false,
    ...o,
  });
  // Managed parts: the image Supabase itself runs is the most useful "source" to show.
  const managedSrc = (image) => ({ repo: null, branch: null, image, rootDirectory: null, dockerfilePath: null, configFile: null });

  const services = [];
  // Database
  const dbNotes = [
    `Supabase Postgres ${pgVersion || '(version unknown)'}${p.database?.postgres_engine ? `, engine ${p.database.postgres_engine}` : ''}. The image is the one Supabase runs; it carries the roles, schemas and extensions the auth, storage and realtime services expect. Plain \`${dbImage('postgres', pgVersion?.split('.')[0]) || 'postgres'}\` works for the data alone.`,
    'Copy: `pg_dump` from the session pooler or direct connection (`supabase db dump` writes roles, schema and data separately). Auth users, RLS policies, triggers, pg_cron jobs and realtime publications are in the dump; auth users move with the `auth` schema.',
    'The database password cannot be read through the API: take it from where you keep it, or reset it in the dashboard.',
  ];
  if (sslOn !== undefined) dbNotes.push(`SSL enforcement: ${sslOn ? 'on (clients must use sslmode=require or stricter)' : 'off'}.`);
  if (restricted) dbNotes.push(`Network restrictions: only ${cidrs.join(', ')} may connect.`);
  if (!instanceSize) dbNotes.push('Compute size not listed in the project add-ons (Free plan projects run on nano).');
  if (pgCfg && Object.values(pgCfg).some((v) => v != null)) dbNotes.push(`Custom Postgres settings: ${Object.entries(pgCfg).filter(([, v]) => v != null).map(([k, v]) => `${k}=${v}`).join(', ')}.`);
  services.push(svc({
    id: `${r}:database`, name: 'database', kind: 'postgres', plan: instanceSize,
    suggestedImage: pgVersion ? `supabase/postgres:${pgVersion}` : dbImage('postgres', null),
    source: managedSrc(pgVersion ? `supabase/postgres:${pgVersion}` : 'supabase/postgres'),
    domains: { platform: [], custom: [], tcp: p.database?.host ? [{ host: `${p.database.host}:5432`, appPort: 5432 }] : [] },
    volumes: disk?.attributes?.size_gb ? [{ name: 'database-disk', mountPath: '/var/lib/postgresql/data', sizeMB: disk.attributes.size_gb * 1024, usedMB: mb(diskUtil?.metrics?.fs_used_bytes) ?? 0 }] : [],
    variables: { POSTGRES_USER: 'postgres', POSTGRES_DB: 'postgres', POSTGRES_PASSWORD: HIDDEN },
    notes: dbNotes,
  }));

  // API gateway: PostgREST, Realtime, and the public URL every client uses.
  const apiNotes = [`Clients use https://${apiHost}${vanityHost ? ` (vanity subdomain ${vanityHost})` : ''}${custom.length ? ` or the custom domain ${custom[0].domain} (status ${custom[0].status})` : ''}. Self-hosted Supabase serves the same paths (/rest/v1, /auth/v1, /storage/v1, /functions/v1, /realtime/v1) behind its gateway.`];
  if (postgrest) apiNotes.push(`PostgREST: exposed schemas \`${postgrest.db_schema}\`, max rows ${postgrest.max_rows}${postgrest.db_extra_search_path ? `, extra search path \`${postgrest.db_extra_search_path}\`` : ''}.`);
  apiNotes.push('Realtime has no settings to export here; its publications live in the database dump.');
  services.push(svc({
    id: `${r}:api`, name: 'api', kind: 'other', suggestedImage: 'postgrest/postgrest', source: managedSrc('postgrest/postgrest'),
    domains: { platform: [{ domain: apiHost, port: null }, ...(vanityHost ? [{ domain: vanityHost, port: null }] : [])], custom: custom.map(({ domain, port }) => ({ domain, port })), tcp: [] },
    variables: { PGRST_DB_URI: '${{shared.DATABASE_URL}}', PGRST_DB_SCHEMAS: postgrest?.db_schema || 'public' },
    notes: apiNotes,
  }));

  // Auth
  const authSettings = auth ? Object.fromEntries(Object.entries(auth).filter(([k, v]) => v != null && AUTH_KEEP.test(k) && !(SECRET_FIELD.test(k) && !/_enabled$/.test(k)))) : null;
  const providers = auth ? Object.entries(auth).filter(([k, v]) => v === true && /^external_[a-z0-9_]+_enabled$/.test(k)).map(([k]) => k.replace(/^external_|_enabled$/g, '')) : [];
  const authNotes = [];
  if (auth) {
    authNotes.push(`Sign-in methods enabled: ${providers.join(', ') || 'none'}${auth.disable_signup ? '; new sign-ups disabled' : ''}.`);
    if (auth.site_url) authNotes.push(`Site URL ${auth.site_url}${auth.uri_allow_list ? `; redirect allow list ${auth.uri_allow_list}` : ''}.`);
    authNotes.push(auth.smtp_host ? `Custom SMTP: ${auth.smtp_host}${auth.smtp_port ? ':' + auth.smtp_port : ''} (password not exported).` : 'E-mail goes through the built-in Supabase SMTP; a self-hosted setup needs its own SMTP server.');
    if (providers.some((x) => !['email', 'phone', 'anonymous_users'].includes(x))) authNotes.push('OAuth client secrets are not exported: copy them from each provider\'s console.');
  }
  authNotes.push('Users, identities and password hashes live in the `auth` schema and move with the database dump; signed-in sessions stay valid only if the JWT secret moves too.');
  services.push(svc({ id: `${r}:auth`, name: 'auth', kind: 'auth', suggestedImage: 'supabase/gotrue', source: managedSrc('supabase/gotrue'), variables: { GOTRUE_DB_DATABASE_URL: '${{shared.DATABASE_URL}}', ...(auth?.site_url ? { GOTRUE_SITE_URL: auth.site_url } : {}) }, notes: authNotes }));

  // Storage
  const stNotes = [];
  if (storageCfg) stNotes.push(`Upload limit ${mb(storageCfg.fileSizeLimit)} MB per file; image transformation ${storageCfg.features?.imageTransformation?.enabled ? 'on' : 'off'}; S3 protocol ${storageCfg.features?.s3Protocol?.enabled ? 'on' : 'off'}.`);
  stNotes.push(`Copy objects with \`rclone sync\` through the S3 endpoint https://${apiHost}/storage/v1/s3 (S3 access keys from Project Settings > Storage). Bucket and object metadata (including RLS policies on storage.objects) are in the \`storage\` schema of the database dump.`);
  stNotes.push('The Management API lists buckets but not their object count or size.');
  services.push(svc({ id: `${r}:storage`, name: 'storage', kind: 'object-storage', suggestedImage: 'supabase/storage-api', source: managedSrc('supabase/storage-api'), variables: { DATABASE_URL: '${{shared.DATABASE_URL}}' }, notes: stNotes }));

  // Edge function secrets: names only (the API returns digests, never values). SUPABASE_* are injected by the platform.
  const secretNames = secrets.map((s) => s.name).filter((n) => !/^SUPABASE_/.test(n)).sort();
  for (const f of functions) {
    const name = fnName(f.slug, taken);
    taken.add(name);
    services.push(svc({
      id: f.id, name, kind: 'function', status: f.status, lastDeployAt: f.updated_at ? new Date(f.updated_at).toISOString() : null,
      source: { repo: null, branch: null, image: null, rootDirectory: `supabase/functions/${f.slug}`, dockerfilePath: null, configFile: f.import_map ? f.import_map_path || null : null },
      build: { builder: 'Supabase Edge Functions (Deno)', buildCommand: null },
      domains: { platform: [{ domain: `${apiHost}/functions/v1/${f.slug}`, port: null }], custom: [], tcp: [] },
      variables: Object.fromEntries(secretNames.map((n) => [n, `\${{shared.${n}}}`])),
      notes: [
        `Edge Function \`${f.slug}\`, version ${f.version}, entrypoint ${base(f.entrypoint_path) || 'unknown'}${f.import_map ? `, import map ${base(f.import_map_path)}` : ''}, JWT check ${f.verify_jwt ? 'on' : 'off (public endpoint)'}.`,
        `Get the source with \`supabase functions download ${f.slug}\`. It runs on Deno: self-hosted Supabase runs all functions in one supabase/edge-runtime container; elsewhere, Deno Deploy or a Deno container.`,
      ],
    }));
  }

  // Shared variables: what clients and functions are configured with.
  const key = (pred) => keys.find(pred);
  const anon = key((k) => k.type === 'legacy' && k.name === 'anon');
  const publishable = key((k) => k.type === 'publishable');
  const shared = {
    SUPABASE_URL: `https://${apiHost}`,
    DATABASE_URL: 'postgresql://postgres:${{database.POSTGRES_PASSWORD}}@${{database.PRIVATE_HOST}}:5432/postgres',
  };
  if (anon) shared.SUPABASE_ANON_KEY = showValues && anon.api_key ? anon.api_key : HIDDEN;
  if (publishable) shared.SUPABASE_PUBLISHABLE_KEY = showValues && publishable.api_key ? publishable.api_key : HIDDEN;
  if (keys.some((k) => k.type === 'secret' || k.name === 'service_role')) shared.SUPABASE_SERVICE_ROLE_KEY = HIDDEN;
  for (const n of secretNames) shared[n] = HIDDEN;

  const settings = {
    api: postgrest ? Object.fromEntries(['db_schema', 'db_extra_search_path', 'max_rows', 'db_pool'].filter((k) => postgrest[k] != null).map((k) => [k, postgrest[k]])) : null,
    auth: authSettings,
    database: pgCfg ? Object.fromEntries(Object.entries(pgCfg).filter(([, v]) => v != null)) : null,
    storage: storageCfg ? { fileSizeLimit: storageCfg.fileSizeLimit, features: { imageTransformation: { enabled: !!storageCfg.features?.imageTransformation?.enabled }, s3Protocol: { enabled: !!storageCfg.features?.s3Protocol?.enabled } } } : null,
    network: cidrs ? { restrictions: cidrs } : null,
    sslEnforcement: sslOn ?? null,
  };

  return {
    services,
    sharedVariables: shared,
    buckets: buckets.map((b) => ({ name: b.name, id: b.id, public: !!b.public, objects: null, sizeMB: null, note: `${b.public ? 'public' : 'private'}; size not in the API` })),
    settings,
    functions: functions.map((f) => ({ slug: f.slug, entrypoint: base(f.entrypoint_path), importMap: f.import_map ? base(f.import_map_path) : null, verifyJwt: f.verify_jwt })),
    secretNames,
    instanceSize,
    customDomain: custom[0]?.domain || null,
    vanityHost,
  };
}

export async function inventory(projectId, { environment, showValues = false } = {}) {
  const p = await resolveProject(projectId);
  const notes = [
    'Self-hosted Supabase (the official docker compose from supabase/supabase, https://supabase.com/docs/guides/self-hosting/docker) runs the same parts: Postgres, auth (GoTrue), PostgREST, realtime, storage, edge runtime, behind one gateway. The docker-compose draft here only sketches it; start from the official file, which pins image versions and wires the JWT secret and keys.',
    'Not exported: logs, backups and PITR settings, SSO/SAML providers, third-party auth, database webhooks and the e-mail templates (copy them from the dashboard).',
  ];
  const branches = await get(`/v1/projects/${p.ref}/branches`).catch(() => []);
  const extra = branches.filter((b) => !b.is_default && b.project_ref && b.project_ref !== p.ref);
  const want = (name, id) => !environment || environment === name || environment === id;
  const envs = [];
  if (want('production', p.ref)) {
    const d = await readProject(p, { showValues, notes, label: 'production' });
    envs.push({ id: p.ref, name: 'production', ...d });
  }
  for (const b of extra) {
    if (!want(b.name, b.project_ref)) continue;
    const bp = await get(`/v1/projects/${b.project_ref}`).catch(() => ({ ref: b.project_ref, name: b.name, region: p.region, status: b.preview_project_status, database: {} }));
    const d = await readProject(bp, { showValues, notes, label: `branch ${b.name}` });
    envs.push({ id: b.project_ref, name: b.name, branch: { id: b.id, gitBranch: b.git_branch || null, persistent: !!b.persistent, parentRef: p.ref, status: b.status }, ...d });
  }
  if (!envs.length) throw new Error(`No environment "${environment}" in ${p.name} (production or a branch name)`);
  if (extra.length) notes.push(`Branches: ${extra.map((b) => `${b.name}${b.git_branch ? ` (git ${b.git_branch})` : ''}${b.persistent ? ', persistent' : ''}`).join('; ')}. Each branch is its own Supabase project; preview branches usually carry seed data only.`);
  return {
    exportedAt: new Date().toISOString(),
    project: { id: p.ref, name: p.name, description: null, workspace: p.organization_slug || p.organization_id || null, organizationId: p.organization_slug || p.organization_id || null, region: p.region, createdAt: p.created_at || null, updatedAt: null },
    valuesShown: showValues,
    notes: [...new Set(notes)],
    environments: envs,
  };
}

// ---------------------------------------------------------------- Terraform
// supabase/supabase provider. Settings are JSON strings; they are written as jsonencode({...}).

// HCL object/array literal for jsonencode(). depth is the indentation of the closing bracket.
function hcl(v, depth) {
  const pad = (n) => '  '.repeat(n);
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return str(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.length ? `[\n${v.map((x) => pad(depth + 1) + hcl(x, depth + 1)).join(',\n')},\n${pad(depth)}]` : '[]';
  const e = Object.entries(v).filter(([, x]) => x !== undefined && x !== null);
  if (!e.length) return '{}';
  const w = Math.max(...e.map(([k]) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? k : str(k)).length));
  return `{\n${e.map(([k, x]) => `${pad(depth + 1)}${(/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? k : str(k)).padEnd(w)} = ${hcl(x, depth + 1)}`).join('\n')}\n${pad(depth)}}`;
}
const json = (v) => (v && Object.keys(v).length ? ref(`jsonencode(${hcl(v, 1)})`) : undefined);

export function terraform(inv) {
  const R = [];
  const p = inv.project;
  const main = inv.environments.find((e) => e.id === p.id);
  const notes = [
    'The database password is not readable through the API. `supabase_project` sets `lifecycle { ignore_changes = [database_password] }` as the provider docs advise for imports, so any placeholder works until you choose to manage it.',
    'Storage buckets, custom domains, vanity subdomains and API keys have no resource in the Supabase provider.',
    'Auth settings leave out every secret (SMTP password, OAuth client secrets, hook secrets); add them as sensitive variables if Terraform should own them.',
    'Pooler (Supavisor) and realtime settings are not exported.',
  ];
  if (!main) {
    notes.push('Only branches were exported (--env); the parent project is referenced by its ref.');
  }
  const proj = tfName(p.name);
  const projRef = main ? ref(`supabase_project.${proj}.id`) : p.id;
  if (main) {
    R.push({
      type: 'supabase_project', name: p.name, importId: p.id, comment: `Organization: ${p.organizationId || 'n/a'}`,
      body: {
        organization_id: p.organizationId || '',
        name: p.name,
        region: p.region,
        instance_size: main.instanceSize || undefined,
        database_password: secret('database_password', ''),
        lifecycle: block({ ignore_changes: [ref('database_password')] }),
      },
    });
    const s = main.settings || {};
    R.push({
      type: 'supabase_settings', name: p.name, importId: p.id,
      body: {
        project_ref: projRef,
        api: json(s.api), auth: json(s.auth), database: json(s.database), network: json(s.network), storage: json(s.storage),
        ssl_enforcement: s.sslEnforcement ?? undefined,
      },
    });
    for (const f of main.functions || []) {
      const dir = `\${path.module}/supabase/functions/${f.slug}`;
      R.push({
        type: 'supabase_edge_function', name: `fn_${f.slug}`, importId: `${p.id}/${f.slug}`,
        comment: `JWT check ${f.verifyJwt ? 'on' : 'off'} (the provider has no verify_jwt attribute; it comes from supabase/config.toml or the deploy flag).\nImport downloads the deployed source into ./supabase/functions/${f.slug}.`,
        body: {
          project_ref: projRef,
          slug: f.slug,
          entrypoint: ref(`"${dir}/${f.entrypoint || 'index.ts'}"`),
          import_map: f.importMap ? ref(`"${dir}/${f.importMap}"`) : undefined,
        },
      });
    }
    if (main.secretNames?.length) {
      R.push({
        type: 'supabase_edge_function_secrets', name: p.name, importId: p.id,
        comment: 'Supabase never returns secret values: fill them in terraform.tfvars.',
        body: { project_ref: projRef, secrets: main.secretNames.map((n) => ({ name: n, value: secret(tfName(`secret_${n}`), '') })) },
      });
    }
    if (main.customDomain) notes.push(`Custom domain ${main.customDomain}: manage it with \`supabase domains\`; DNS stays wherever it is hosted.`);
    if (main.buckets?.length) notes.push(`Buckets (${main.buckets.map((b) => `${b.name}${b.public ? ' public' : ''}`).join(', ')}) are created by SQL (storage.buckets) or the Storage API, not by this provider.`);
  }
  for (const e of inv.environments.filter((x) => x.branch)) {
    R.push({
      type: 'supabase_branch', name: `branch_${e.name}`, importId: `${e.branch.parentRef}/${e.branch.id}`,
      comment: `Branch project ${e.id}. Its settings and functions are not exported as resources.`,
      body: { parent_project_ref: projRef, git_branch: e.branch.gitBranch || e.name, persistent: e.branch.persistent, region: undefined },
    });
    if (!e.branch.gitBranch) notes.push(`Branch ${e.name} has no Git branch; git_branch is set to its name. Check it.`);
  }
  return {
    provider: { name: 'supabase', source: 'supabase/supabase', version: '~> 1.12', tokenEnv: 'SUPABASE_ACCESS_TOKEN', config: {} },
    resources: R,
    notes: [...new Set(notes)],
  };
}

export default {
  platform: 'supabase', title: 'Supabase', tool: 'supabase-export', version: VERSION, projectNoun: 'project',
  auth: 'SUPABASE_ACCESS_TOKEN (personal access token, supabase.com/dashboard/account/tokens), or ~/.supabase/access-token.',
  listProjects, inventory, terraform,
};
