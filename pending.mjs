import { readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

// pending.json is our "waiting room" for risky actions
const FILE = fileURLToPath(new URL("pending.json", import.meta.url));

export async function loadPending() {
  try {
    return JSON.parse(await readFile(FILE, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return []; // file doesn't exist yet = empty queue
    throw err;
  }
}

export async function savePending(list) {
  await writeFile(FILE, JSON.stringify(list, null, 2));
}

// Add a request to the queue. Nothing touches the database here.
export async function addPending(type, payload, summary) {
  const list = await loadPending();
  const action = {
    id: randomUUID().slice(0, 8), // short random id like "1e2d61d7"
    type,                         // "create" | "update" | "delete"
    payload,                      // the data needed to run it later
    summary,                      // human-readable description
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  list.push(action);
  await savePending(list);
  return action;
}
