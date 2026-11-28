import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { supabase } from "./db.mjs";
import { addPending, loadPending } from "./pending.mjs";

const server = new McpServer({ name: "task-manager", version: "1.0.0" });

// Helpers to build tool replies in the shape MCP expects
const ok = (data) => ({
  content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});
const fail = (message) => ({
  content: [{ type: "text", text: `Error: ${cleanError(message)}` }],
  isError: true, // tells the AI the tool failed
});

// Database errors are not always neat one-liners. Supabase's firewall
// (Cloudflare) can block suspicious-looking requests (e.g. text containing
// "drop table") and reply with a whole HTML web page. Never pass raw HTML
// or huge messages to the AI: it wastes context and can leak details.
function cleanError(message) {
  const msg = String(message ?? "Unknown error");
  if (/<!doctype|<html/i.test(msg)) {
    return "The database service blocked this request (it looked suspicious to its firewall). Try different wording.";
  }
  return msg.length > 300 ? msg.slice(0, 300) + "..." : msg;
}

// Reusable input rules
const STATUS = z.enum(["todo", "in_progress", "done"]);
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format");

// Read one task by id (used to check the task exists before queuing a change)
async function getTask(id) {
  const { data, error } = await supabase.from("tasks").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data; // null if not found
}

// ================= READ TOOLS (safe, run immediately) =================

server.registerTool(
  "list_tasks",
  {
    title: "List tasks",
    description:
      "List tasks from the user's task database. Optionally filter by status and/or tasks due on or before a date. Read-only.",
    inputSchema: { status: STATUS.optional(), due_before: DATE.optional() },
    
    inputSchema: { status: STATUS.optional(), due_before: DATE.optional() },
    annotations: { readOnlyHint: true },
  },
  async ({ status, due_before }) => {
    // Build the query step by step, adding filters only if given
    let query = supabase
      .from("tasks")
      .select("*")
      .order("due_date", { ascending: true, nullsFirst: false })
      .limit(50); // never dump unlimited rows into the AI
    if (status) query = query.eq("status", status);
    if (due_before) query = query.lte("due_date", due_before); // lte = "less than or equal"

    const { data, error } = await query;
    if (error) return fail(error.message);
    return ok(data.length ? data : "No tasks found.");
  }
);

server.registerTool(
  "search_tasks",
  {
    title: "Search tasks",
    description: "Search tasks whose title or description contains a keyword. Read-only.",
    inputSchema: { query: z.string().min(1).max(100) },
    annotations: { readOnlyHint: true },
  },
  async ({ query }) => {
    // Remove characters that have special meaning in the filter syntax,
    // so the AI can't accidentally (or deliberately) break the query
    const safe = query.replace(/[%_,()]/g, " ");
    const { data, error } = await supabase
      .from("tasks")
      .select("*")
      .or(`title.ilike.%${safe}%,description.ilike.%${safe}%`) // ilike = case-insensitive match
      .limit(50);
    if (error) return fail(error.message);
    return ok(data.length ? data : `No tasks match "${query}".`);
  }
);

// ============ WRITE TOOLS (risky: queued, NOT executed) ============

server.registerTool(
  "create_task",
  {
    title: "Create task (needs approval)",
    description:
      "Request creating a new task. Does NOT create it immediately: it is queued until the human approves it outside the chat. Tell the user to run `node approve.mjs`.",
    inputSchema: {
      title: z.string().min(1).max(200),
      description: z.string().max(1000).optional(),
      due_date: DATE.optional(),
    },
    // It writes (not read-only), but only ADDS data, never overwrites or removes
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async (input) => {
    const action = await addPending(
      "create",
      input,
      `CREATE task "${input.title}"${input.due_date ? ` due ${input.due_date}` : ""}`
    );
    return ok(
      `PENDING APPROVAL (id ${action.id}): ${action.summary}. Nothing has changed yet. Ask the user to run "node approve.mjs" to approve or reject.`
    );
  }
);

server.registerTool(
  "update_task",
  {
    title: "Update task (needs approval)",
    description: "Request changing a task's title, status, or due date. Queued until the human approves it outside the chat.",
    inputSchema: {
      id: z.number().int().positive(),
      title: z.string().min(1).max(200).optional(),
      status: STATUS.optional(),
      due_date: DATE.optional(),
    },
  },
  async ({ id, ...changes }) => {
    if (Object.keys(changes).length === 0) return fail("Provide at least one field to change.");
    try {
      const task = await getTask(id);
      if (!task) return fail(`No task with id ${id}.`);
      const action = await addPending(
        "update",
        { id, ...changes },
        `UPDATE task ${id} "${task.title}" -> ${JSON.stringify(changes)}`
      );
      return ok(`PENDING APPROVAL (id ${action.id}): ${action.summary}. Nothing has changed yet. Ask the user to run "node approve.mjs".`);
    } catch (err) {
      return fail(err.message);
    }
  }
);

server.registerTool(
  "delete_task",
  {
    title: "Delete task (needs approval)",
    // Only ONE id per call, so "delete everything" is impossible in one step
    description: "Request deleting ONE task by id. Queued until the human approves it outside the chat. Never delete many tasks at once.",
    inputSchema: { id: z.number().int().positive() },
    annotations: { destructiveHint: true },
  },
  async ({ id }) => {
    try {
      const task = await getTask(id);
      if (!task) return fail(`No task with id ${id}.`);
      const action = await addPending("delete", { id }, `DELETE task ${id} "${task.title}"`);
      return ok(`PENDING APPROVAL (id ${action.id}): ${action.summary}. Nothing has changed yet. Ask the user to run "node approve.mjs".`);
    } catch (err) {
      return fail(err.message);
    }
  }
);

// Lets the AI check what happened after you approved or rejected
server.registerTool(
  "check_action",
  {
    title: "Check approval status",
    description: "Check whether a pending action was approved, rejected, or is still waiting.",
    inputSchema: { action_id: z.string().min(1) },
    annotations: { readOnlyHint: true }, // only reads pending.json
  },
  async ({ action_id }) => {
    const action = (await loadPending()).find((a) => a.id === action_id);
    return action
      ? ok({ id: action.id, summary: action.summary, status: action.status })
      : fail(`No action with id ${action_id}.`);
  }
);

await server.connect(new StdioServerTransport());
console.error("task-manager MCP server running"); // stderr only, never console.log
