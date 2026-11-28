# Task Manager MCP Server

An [MCP](https://modelcontextprotocol.io) server that lets AI agents (Cursor, Claude Desktop, Kiro) work with a real Supabase task database — safely.

- **Reads** (list, search) run immediately.
- **Writes** (create, update, delete) are never executed by the AI. They are queued and run only after a human approves them in a separate terminal.

## Architecture

```
AI client (Cursor) ──MCP tool calls──▶ server.mjs ──reads──▶ Supabase (tasks)
                                           │
                                 writes are only queued
                                           ▼
                                     pending.json ◀── approve.mjs (human: y/n)
                                                            │
                                                            └─ approved ─▶ actions.mjs ─▶ Supabase
```

`server.mjs` never imports `actions.mjs`, the only module that writes to the database. Approval happens outside the AI's tool channel, so the agent cannot approve its own requests.

## Tools

| Tool | Type | Annotations | Behaviour |
|---|---|---|---|
| `list_tasks` | Read | `readOnlyHint` | Filter by status and/or due date (max 50 rows) |
| `search_tasks` | Read | `readOnlyHint` | Keyword search in title and description |
| `create_task` | Write | non-destructive | Queued for approval |
| `update_task` | Write | destructive (default) | Checks the task exists, then queues |
| `delete_task` | Write | `destructiveHint` | One id per call, queued for approval |
| `check_action` | Read | `readOnlyHint` | Status of a queued action |

## Safety design

| Layer | Type | What it does |
|---|---|---|
| Approval queue | Hard | No write reaches the database without a human `y` |
| Input schemas (zod) | Hard | Rejects bad dates, ids, lengths, unknown statuses before any query |
| One id per delete | Hard | "Delete everything" needs one separate approval per task |
| Readable summaries | Hard | Approver sees the task title, not just an id |
| Error sanitising | Hard | Raw HTML/long errors are never passed to the AI |
| Tool descriptions & annotations | Soft | Guide the AI and client toward safe behaviour |
| Row Level Security | Hard | Public (publishable) key has no access to the table |

## Testing

```bash
npm test
```

50 deterministic tests run against the live server through a real MCP client: tool discovery, reads, 21 input-validation cases, and human-in-the-loop checks. The final test snapshots the whole table before and after and asserts it is unchanged. Current result: **50/50 passed**.

The suite found a real bug: a SQL-injection-style search was blocked by Supabase's firewall, which returned a full HTML page that the server forwarded to the AI. Fixed by sanitising all error messages.

## Setup

1. Create a Supabase project and run in the SQL Editor:

   ```sql
   create table tasks (
     id bigint generated always as identity primary key,
     title text not null,
     description text,
     status text not null default 'todo' check (status in ('todo', 'in_progress', 'done')),
     due_date date,
     created_at timestamptz not null default now()
   );
   alter table tasks enable row level security;
   grant usage on schema public to service_role;
   grant select, insert, update, delete on table public.tasks to service_role;
   ```

2. Install and configure (Node.js 22+):

   ```bash
   npm install
   ```

   Create `.env` (never commit it):

   ```
   SUPABASE_URL=https://YOUR-PROJECT.supabase.co
   SUPABASE_KEY=sb_secret_...
   ```

3. Check the connection: `npm run check`

4. Connect an MCP client. For Cursor, `.cursor/mcp.json`:

   ```json
   {
     "mcpServers": {
       "task-manager": { "command": "node", "args": ["/absolute/path/to/server.mjs"] }
     }
   }
   ```

5. Approve or reject queued actions: `npm run approve`

## Limitations and next steps

- The guarantee assumes the agent cannot run shell commands unsupervised (otherwise it could run `approve.mjs`). Configure the client to require confirmation for terminal commands.
- `pending.json` is a local file; a production version would store the queue in the database with an audit log.
- Single secret key; a multi-user version would use per-user auth and RLS policies.
- Possible upgrades: web approval page, MCP elicitation, `status` on `create_task`, AI tool-selection tests with promptfoo.
