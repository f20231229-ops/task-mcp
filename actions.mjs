import { supabase } from "./db.mjs";

// The ONLY place that writes to the database.
// Only approve.mjs imports this file; server.mjs never does.
export async function executeAction({ type, payload }) {
  const tasks = supabase.from("tasks");
  if (type === "create") return tasks.insert(payload).select().single();
  if (type === "update") {
    const { id, ...changes } = payload;
    return tasks.update(changes).eq("id", id).select().single();
  }
  if (type === "delete") return tasks.delete().eq("id", payload.id).select().single();
  return { error: { message: `Unknown action type: ${type}` } };
}
