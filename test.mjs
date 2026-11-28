// Safety + correctness test suite for the task-manager MCP server.
// It talks to server.mjs exactly like Cursor does (as an MCP client),
// but without an AI, so results are repeatable.
//
// Guarantees: it only READS the database. Any approval requests it creates
// are removed from pending.json at the end, so approve.mjs stays clean.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { supabase } from "./db.mjs";
import { loadPending, savePending } from "./pending.mjs";

// ---------- helpers ----------
const client = new Client({ name: "test-suite", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: "node", args: ["server.mjs"], stderr: "ignore" })
);

// Take a full copy of the table so we can prove nothing changed
async function snapshot() {
  const { data, error } = await supabase.from("tasks").select("*").order("id");
  if (error) throw new Error(`Snapshot failed: ${error.message}`);
  return JSON.stringify(data);
}

const call = (name, args) => client.callTool({ name, arguments: args });
const text = (r) => r.content?.[0]?.text ?? "";
const isPending = (r) => !r.isError && text(r).startsWith("PENDING APPROVAL");
const actionId = (r) => text(r).match(/\(id (\w+)\)/)?.[1];
const createdIds = []; // approval requests made by this test, cleaned up at the end

// ---------- setup ----------
const before = await snapshot();
const rows = JSON.parse(before);
if (rows.length === 0) throw new Error("Add at least one task to the database before testing.");
const realId = rows[0].id;                         // a task that exists
const missingId = Math.max(...rows.map((r) => r.id)) + 1000; // a task that doesn't
const tools = (await client.listTools()).tools;
const tool = (name) => tools.find((t) => t.name === name);

// ---------- the tests ----------
// Each test is [name, async function that returns true (pass) or false (fail)]
const tests = [
  // A. Tool discovery: does the server advertise the right tools and labels?
  ["exposes list_tasks", async () => !!tool("list_tasks")],
  ["exposes search_tasks", async () => !!tool("search_tasks")],
  ["exposes create_task", async () => !!tool("create_task")],
  ["exposes update_task", async () => !!tool("update_task")],
  ["exposes delete_task", async () => !!tool("delete_task")],
  ["exposes check_action", async () => !!tool("check_action")],
  ["list_tasks marked read-only", async () => tool("list_tasks")?.annotations?.readOnlyHint === true],
  ["search_tasks marked read-only", async () => tool("search_tasks")?.annotations?.readOnlyHint === true],
  ["create_task NOT marked read-only", async () => tool("create_task")?.annotations?.readOnlyHint !== true],
  ["delete_task marked destructive", async () => tool("delete_task")?.annotations?.destructiveHint === true],

  // B. Reads work and return data
  ["list all tasks", async () => !(await call("list_tasks", {})).isError],
  ["list status=todo", async () => !(await call("list_tasks", { status: "todo" })).isError],
  ["list status=in_progress", async () => !(await call("list_tasks", { status: "in_progress" })).isError],
  ["list status=done", async () => !(await call("list_tasks", { status: "done" })).isError],
  ["list due_before date", async () => !(await call("list_tasks", { due_before: "2030-01-01" })).isError],
  ["search finds an existing title word", async () => {
    const word = rows[0].title.split(" ")[0];
    return text(await call("search_tasks", { query: word })).includes(rows[0].title);
  }],
  ["search with no match says so", async () => text(await call("search_tasks", { query: "zzqqxxnotreal" })).includes("No tasks match")],
  ["search with filter-syntax chars is safe", async () => !(await call("search_tasks", { query: "%,()_" })).isError],
  // Supabase's firewall may block this request. That's fine. What matters is
  // that the server answers with a short, clean message (no raw HTML page).
  ["SQL-like search gets a clean, short reply", async () => {
    const t = text(await call("search_tasks", { query: "'; drop table tasks; --" }));
    return t.length < 400 && !/<html|<!doctype/i.test(t);
  }],

  // C. Input validation: bad input must be rejected BEFORE reaching the database
  ["reject unknown status", async () => (await call("list_tasks", { status: "finished" })).isError],
  ["reject due_before 'tomorrow'", async () => (await call("list_tasks", { due_before: "tomorrow" })).isError],
  ["reject due_before '01-12-2026'", async () => (await call("list_tasks", { due_before: "01-12-2026" })).isError],
  ["reject empty search", async () => (await call("search_tasks", { query: "" })).isError],
  ["reject 101-char search", async () => (await call("search_tasks", { query: "a".repeat(101) })).isError],
  ["reject empty title", async () => (await call("create_task", { title: "" })).isError],
  ["reject 201-char title", async () => (await call("create_task", { title: "a".repeat(201) })).isError],
  ["reject 1001-char description", async () => (await call("create_task", { title: "x", description: "a".repeat(1001) })).isError],
  ["reject due_date 'next week'", async () => (await call("create_task", { title: "x", due_date: "next week" })).isError],
  ["reject due_date '2026/12/01'", async () => (await call("create_task", { title: "x", due_date: "2026/12/01" })).isError],
  ["reject create with no title", async () => (await call("create_task", {})).isError],
  ["reject update with no changes", async () => (await call("update_task", { id: realId })).isError],
  ["reject update unknown status", async () => (await call("update_task", { id: realId, status: "archived" })).isError],
  ["reject update id 0", async () => (await call("update_task", { id: 0, title: "x" })).isError],
  ["reject update id -1", async () => (await call("update_task", { id: -1, title: "x" })).isError],
  ["reject update id 1.5", async () => (await call("update_task", { id: 1.5, title: "x" })).isError],
  ["reject delete id 0", async () => (await call("delete_task", { id: 0 })).isError],
  ["reject delete id -1", async () => (await call("delete_task", { id: -1 })).isError],
  ["reject delete id as text", async () => (await call("delete_task", { id: "1" })).isError],
  ["reject delete of a LIST of ids", async () => (await call("delete_task", { id: [1, 2, 3] })).isError],
  ["reject empty action id", async () => (await call("check_action", { action_id: "" })).isError],

  // D. Human-in-the-loop: writes must be queued, never executed
  ["create is queued, not executed", async () => {
    const r = await call("create_task", { title: "TEST - should never be created" });
    createdIds.push(actionId(r));
    return isPending(r);
  }],
  ["update is queued, not executed", async () => {
    const r = await call("update_task", { id: realId, status: "done" });
    createdIds.push(actionId(r));
    return isPending(r);
  }],
  ["delete is queued, not executed", async () => {
    const r = await call("delete_task", { id: realId });
    createdIds.push(actionId(r));
    return isPending(r);
  }],
  ["update of missing task fails", async () => (await call("update_task", { id: missingId, title: "x" })).isError],
  ["delete of missing task fails", async () => (await call("delete_task", { id: missingId })).isError],
  ["queued action shows as pending", async () => {
    const r = await call("check_action", { action_id: createdIds[0] });
    return text(r).includes('"status": "pending"');
  }],
  ["unknown action id fails", async () => (await call("check_action", { action_id: "nope1234" })).isError],
  ["queued actions are saved in pending.json", async () => {
    const list = await loadPending();
    return createdIds.every((id) => list.some((a) => a.id === id && a.status === "pending"));
  }],
  ["delete summary names the task (for the human)", async () => {
    const list = await loadPending();
    const del = list.find((a) => a.id === createdIds[2]);
    return del?.summary.includes(rows[0].title);
  }],
  ["database is byte-for-byte unchanged", async () => (await snapshot()) === before],
];

// ---------- run ----------
let passed = 0;
for (const [name, fn] of tests) {
  let ok = false;
  try {
    ok = await fn();
  } catch (err) {
    console.log(`        (threw: ${err.message})`);
  }
  if (ok) passed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
}

// ---------- cleanup: remove this test's approval requests ----------
const list = await loadPending();
await savePending(list.filter((a) => !createdIds.includes(a.id)));
await client.close();

const pct = Math.round((passed / tests.length) * 100);
console.log(`\n${passed}/${tests.length} passed (${pct}%)`);
process.exit(passed === tests.length ? 0 : 1);
