// Fake Supabase Management API with a typical project (Postgres, auth with Google sign-in, two storage
// buckets, two edge functions, function secrets, a custom domain, a staging branch), for tests.
// Shapes follow https://api.supabase.com/api/v1-json.
import { createServer } from 'node:http';

const REF = 'abcdefghijklmnopqrst';
const BRANCH_REF = 'stagingbranchrefxxxx';
const proj = (ref, name, extra = {}) => ({
  id: ref, ref, organization_id: 'acmeorgslug', organization_slug: 'acmeorgslug', name, region: 'eu-central-1',
  created_at: '2025-03-01T00:00:00Z', status: 'ACTIVE_HEALTHY',
  database: { host: `db.${ref}.supabase.co`, version: '15.8.1.085', postgres_engine: '15', release_channel: 'ga' }, ...extra,
});
const projects = [proj(REF, 'shop')];
const branchProject = proj(BRANCH_REF, 'staging');

const fn = (slug, o) => ({
  id: `fn-${slug}`, slug, name: slug, status: 'ACTIVE', version: 12, created_at: 1730000000000, updated_at: 1765000000000,
  verify_jwt: true, import_map: false, entrypoint_path: `file:///tmp/build/supabase/functions/${slug}/index.ts`, import_map_path: null,
  ezbr_sha256: 'e3b0c442', source_sha256: 'a1b2c3d4', ...o,
});

const per = {
  [REF]: {
    branches: [
      { id: 'br-main', name: 'main', project_ref: REF, parent_project_ref: REF, is_default: true, git_branch: 'main', persistent: true, status: 'FUNCTIONS_DEPLOYED', created_at: '2025-03-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', with_data: false },
      { id: '7f0c7e3a-1111-4222-8333-944455556666', name: 'staging', project_ref: BRANCH_REF, parent_project_ref: REF, is_default: false, git_branch: 'staging', persistent: true, status: 'FUNCTIONS_DEPLOYED', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', with_data: false, preview_project_status: 'ACTIVE_HEALTHY' },
    ],
    functions: [
      fn('stripe-webhook', { verify_jwt: false, import_map: true, import_map_path: 'file:///tmp/build/supabase/functions/stripe-webhook/deno.json' }),
      fn('nightly-digest', {}),
    ],
    'storage/buckets': [
      { id: 'avatars', name: 'avatars', owner: '', created_at: '2025-03-02T00:00:00Z', updated_at: '2025-03-02T00:00:00Z', public: true },
      { id: 'invoices', name: 'invoices', owner: '', created_at: '2025-03-02T00:00:00Z', updated_at: '2025-03-02T00:00:00Z', public: false },
    ],
    // The real API returns a digest as value; the fake puts secrets there to prove they are never copied.
    secrets: [
      { name: 'STRIPE_SECRET_KEY', value: 'FAKE0secret0value0for0tests', updated_at: '2026-12-01T00:00:00Z' },
      { name: 'ADMIN', value: 'hunter2', updated_at: '2026-12-01T00:00:00Z' },
      { name: 'SUPABASE_URL', value: 'digest', updated_at: '2026-12-01T00:00:00Z' },
      { name: 'SUPABASE_SERVICE_ROLE_KEY', value: 'digest', updated_at: '2026-12-01T00:00:00Z' },
    ],
    'config/auth': {
      site_url: 'https://acme.shop', uri_allow_list: 'https://acme.shop/**', disable_signup: false, jwt_exp: 3600, mailer_autoconfirm: false,
      external_email_enabled: true, external_phone_enabled: false, external_google_enabled: true, external_google_client_id: '1234.apps.googleusercontent.com',
      external_google_secret: 'FAKE0google0secret0hash0value', external_github_enabled: false, external_github_secret: null,
      smtp_host: 'smtp.example.eu', smtp_port: '587', smtp_user: 'hunter2', smtp_pass: 'FAKE0smtp0pass0hash0value', smtp_admin_email: 'noreply@acme.shop',
      hook_send_email_secrets: 'v1,whsec_FAKE0hook0secret', mailer_templates_invite_content: '<h2>You have been invited</h2>', password_min_length: 8,
    },
    postgrest: { db_schema: 'public,graphql_public', max_rows: 1000, db_extra_search_path: 'public,extensions', db_pool: null, jwt_secret: 'FAKE0jwt0secret0for0tests0only' },
    'config/storage': { fileSizeLimit: 52428800, features: { imageTransformation: { enabled: true }, s3Protocol: { enabled: true }, purgeCache: { enabled: false } }, capabilities: { list_v2: true, iceberg_catalog: false }, external: { upstreamTarget: 'main' }, migrationVersion: 'x' },
    'config/database/postgres': { statement_timeout: '10s', max_connections: null },
    'config/disk': { attributes: { iops: 3000, size_gb: 8, throughput_mibps: 125, type: 'gp3' }, last_modified_at: '2026-01-01T00:00:00Z' },
    'config/disk/util': { timestamp: '2026-12-18T00:00:00Z', metrics: { fs_size_bytes: 8589934592, fs_avail_bytes: 6979321856, fs_used_bytes: 1610612736 } },
    'billing/addons': { selected_addons: [{ type: 'compute_instance', variant: { id: 'ci_small', name: 'Small', price: { amount: 0.0206, interval: 'hourly', type: 'usage', description: '' } } }, { type: 'custom_domain', variant: { id: 'cd_default', name: 'Custom domain', price: {} } }], available_addons: [] },
    'api-keys': [
      { name: 'anon', type: 'legacy', id: 'anon', api_key: 'eyJhbGciOiJIUzI1NiJ9.FAKE0anon0key0for0tests.sig' },
      { name: 'service_role', type: 'legacy', id: 'service_role', api_key: 'eyJhbGciOiJIUzI1NiJ9.FAKE0service0role0key.sig' },
      { name: 'default', type: 'publishable', id: 'k1', api_key: 'sb_publishable_FAKE0publishable0key' },
    ],
    'custom-hostname': { status: '5_services_reconfigured', custom_hostname: 'api.acme.shop', data: { success: true, errors: [], messages: [], result: { id: 'x', hostname: 'api.acme.shop', ssl: { status: 'active', validation_records: [], validation_errors: [] }, ownership_verification: { type: 'txt', name: 'n', value: 'v' }, custom_origin_server: `${REF}.supabase.co`, verification_errors: [], status: 'active' } } },
    'vanity-subdomain': { status: 'not-used' },
    'network-restrictions': { entitlement: 'allowed', config: { dbAllowedCidrs: ['203.0.113.0/24'], dbAllowedCidrsV6: [] }, status: 'applied' },
    'ssl-enforcement': { currentConfig: { database: true }, appliedSuccessfully: true },
  },
  [BRANCH_REF]: {
    functions: [fn('nightly-digest', {})],
    'storage/buckets': [],
    secrets: [],
    'api-keys': [{ name: 'anon', type: 'legacy', id: 'anon', api_key: 'eyJhbGciOiJIUzI1NiJ9.FAKE0branch0anon.sig' }],
  },
};

export function start(port = 0) {
  return new Promise((res) => {
    const srv = createServer((req, rsp) => {
      const send = (code, body) => { rsp.statusCode = code; rsp.setHeader('content-type', 'application/json'); rsp.end(JSON.stringify(body)); };
      if (req.method !== 'GET') return send(405, { message: 'read-only test server' });
      if (!/^Bearer \S+/.test(req.headers.authorization || '')) return send(401, { message: 'Unauthorized' });
      const path = req.url.split('?')[0];
      if (path === '/v1/projects') return send(200, projects);
      const m = path.match(/^\/v1\/projects\/([a-z]{20})(?:\/(.+))?$/);
      if (!m) return send(404, { message: 'Not found' });
      const [, ref, sub] = m;
      if (!sub) return ref === REF ? send(200, projects[0]) : ref === BRANCH_REF ? send(200, branchProject) : send(404, { message: 'Project not found' });
      const v = per[ref]?.[sub];
      return v === undefined ? send(404, { message: 'Not found' }) : send(200, v);
    }).listen(port, '127.0.0.1', () => res(srv));
  });
}
