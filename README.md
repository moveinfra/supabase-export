# supabase-export

[![npm](https://img.shields.io/npm/v/supabase-export)](https://www.npmjs.com/package/supabase-export) [![test](https://github.com/moveinfra/supabase-export/actions/workflows/test.yml/badge.svg)](https://github.com/moveinfra/supabase-export/actions/workflows/test.yml)

Status: built from the API documentation and tested against a fake API; not yet run against a real Supabase account.

Read a [Supabase](https://supabase.com) project through the [Management API](https://supabase.com/docs/reference/api/introduction) and write down what is in it, in a form a person can read and another host can use:

- `inventory.md`: the project as parts: the Postgres database (version, compute size, disk size and use, SSL enforcement, network restrictions, custom Postgres settings), the API (public URL, custom domain, vanity subdomain, PostgREST schemas), auth (sign-in methods, site URL, redirect list, SMTP host), storage (buckets, public or private, upload limit), every Edge Function (slug, entrypoint, import map, JWT check), the names of the function secrets, and branches as extra environments. Each part says how to move it
- `inventory.json`: the same data, for scripts
- `docker-compose.yml` and `.env.example`: a draft pointing at [self-hosted Supabase](https://supabase.com/docs/guides/self-hosting/docker): `supabase/postgres` at the same version, GoTrue, PostgREST, storage-api, one build context per function
- `terraform/`: the project as Terraform for the [Supabase provider](https://registry.terraform.io/providers/supabase/supabase/latest), with `import` blocks, so `terraform plan` shows whether the export matches what runs. Secrets become sensitive variables

It also runs as an MCP server, so Claude or another agent can read a Supabase project and plan the move with you.

**Read-only.** It only sends GET requests. Nothing on Supabase is created, changed, paused or deleted.

**Secrets stay hidden by default.** The project URL is shown. The anon and publishable keys are hidden unless you pass `--show-values`. Some things are never exported, with or without that flag: the service role and secret keys, the database password (the API does not return it), function secret values (the API returns only digests), the JWT secret, SMTP and OAuth client secrets. The MCP server has no `--show-values`, so hidden values never reach the agent.

Built by [MoveInfra](https://moveinfra.eu), where we move companies off US clouds to EU ones. Not affiliated with Supabase.

One of a family of exporters with the same output format ([moveinfra.inventory/v1](https://github.com/moveinfra/paas-export-core/blob/main/FORMAT.md)): Railway, Heroku, Render, Fly.io, DigitalOcean App Platform, Supabase, Vercel, Netlify. See [paas-export-core](https://github.com/moveinfra/paas-export-core).

## Use

Node 20 or newer.

```sh
export SUPABASE_ACCESS_TOKEN=...            # supabase.com/dashboard/account/tokens
npx supabase-export projects                # refs and names
npx supabase-export export <ref or name>    # writes ./supabase-export-<name>/
npx supabase-export show <ref or name>      # inventory to stdout (--json for JSON)
```

Options: `--env production` for the main project only, or a branch name (default: the project and all its branches), `--out <dir>`, `--show-values`, `--no-terraform`.

Token lookup, first found wins:

| Source | Notes |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | Personal access token, same variable as the Supabase CLI and the Terraform provider |
| `~/.supabase/access-token` | Written by `supabase login` when no keychain is available. On macOS the CLI keeps the token in the keychain, which this tool does not read |

## MCP server

```sh
claude mcp add -s user supabase-export -e SUPABASE_ACCESS_TOKEN=... -- npx -y supabase-export mcp
```

Claude Desktop, Cursor and other clients:

```json
{
  "mcpServers": {
    "supabase-export": {
      "command": "npx",
      "args": ["-y", "supabase-export", "mcp"],
      "env": { "SUPABASE_ACCESS_TOKEN": "..." }
    }
  }
}
```

| Tool | What it does |
|---|---|
| `supabase_projects` | Projects the token can see |
| `supabase_inventory` | One project as Markdown or JSON |
| `supabase_compose` | docker-compose draft and `.env.example` |
| `supabase_terraform` | The project as Terraform with import blocks |

## What the Terraform covers

| Resource | Import ID |
|---|---|
| `supabase_project` (organization, name, region, compute size; `database_password` as a sensitive variable with `ignore_changes`, as the provider docs advise for imports) | `<project_ref>` |
| `supabase_settings` (API, auth, database, network, storage settings as `jsonencode`, SSL enforcement) | `<project_ref>` |
| `supabase_edge_function`, one per function, entrypoint under `./supabase/functions/<slug>/` where the import puts the source | `<project_ref>/<slug>` |
| `supabase_edge_function_secrets`, names from the API, values as sensitive variables | `<project_ref>` |
| `supabase_branch`, one per non-default branch | `<parent_project_ref>/<branch_id>` |

Not covered, listed in `terraform/NOTES.md`: storage buckets, custom domains and vanity subdomains, API keys, pooler and realtime settings, auth secrets, and `verify_jwt` (the provider has no attribute for it).

## What the compose draft does and doesn't do

It does:
- use the image Supabase runs for the database (`supabase/postgres:<version>`), so roles, schemas and extensions match a `pg_dump` of the project
- put GoTrue, PostgREST and storage-api next to it, wired to the database
- give every function its secrets as entries in `.env.example`

It doesn't:
- replace the [official self-hosting compose](https://supabase.com/docs/guides/self-hosting/docker), which pins image versions and sets up the gateway, realtime, JWT secret and keys. Start from that file and use this draft as a checklist
- copy data. `inventory.md` says how: `pg_dump` for the database (auth users move with the `auth` schema), `rclone` through the S3 endpoint for storage objects, `supabase functions download` for function source (it runs on Deno)

## Tests

```sh
npm test
```

Runs the CLI and MCP server against a fake Management API with a sample project (custom domain, compute add-on, auth with Google sign-in, two buckets, two functions, function secrets, a staging branch), fails if a secret from the sample shows up in any output, and runs `terraform validate` on the generated Terraform when `terraform` is installed.

## Releasing

Bump the version in `package.json` and `server.json` (twice), then push a tag `vX.Y.Z`. The release workflow checks the versions match, runs the tests and publishes to npm (trusted publishing, no token) and the MCP registry.

## License

Apache-2.0
