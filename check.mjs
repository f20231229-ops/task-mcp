import { supabase } from "./db.mjs";

// Same pattern as your fetch warm-up: request → check error → use data
const { data, error } = await supabase.from("tasks").select("*");
if (error) {
  console.error("Failed:", error.message);
} else {
  console.log(`Connected! ${data.length} tasks:`);
  console.table(data);
}
