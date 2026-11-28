import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { loadPending, savePending } from "./pending.mjs";
import { executeAction } from "./actions.mjs";

const waiting = (await loadPending()).filter((a) => a.status === "pending");
if (waiting.length === 0) {
  console.log("No pending actions.");
  process.exit(0);
}

const rl = readline.createInterface({ input, output });

for (const action of waiting) {
  console.log(`\n[${action.id}] ${action.summary}`);
  const answer = (await rl.question("Approve? (y/n): ")).trim().toLowerCase();

  if (answer === "y") {
    const { data, error } = await executeAction(action);
    action.status = error ? "failed" : "approved";
    action.result = error ? error.message : data;
    console.log(error ? `Failed: ${error.message}` : "Done.");
  } else {
    action.status = "rejected"; // anything other than "y" is a safe "no"
    console.log("Rejected. Nothing changed.");
  }
}
rl.close();

// Re-read the file before saving, in case the AI queued new actions
// while you were answering. Only update the ones we handled.
const latest = await loadPending();
for (const a of waiting) {
  const i = latest.findIndex((x) => x.id === a.id);
  if (i >= 0) latest[i] = a;
}
await savePending(latest);
