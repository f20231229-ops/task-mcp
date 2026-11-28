import { createClient } from "@supabase/supabase-js";
import { fileURLToPath } from "node:url";

// Load .env from THIS folder. Cursor may start the server from a different
// folder, so we build the path from this file's location.
// process.loadEnvFile is built into Node 24, so no extra package is needed.
process.loadEnvFile(fileURLToPath(new URL(".env", import.meta.url)));

const { SUPABASE_URL, SUPABASE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error("Missing SUPABASE_URL or SUPABASE_KEY in .env");
}

// One shared client that every other file imports
export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
