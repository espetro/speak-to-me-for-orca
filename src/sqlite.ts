/**
 * Read-only queries against Orca's own SQLite files.
 *
 * Node's built-in `node:sqlite` is used when the worker's runtime has it and it actually answers a
 * trivial query (a runtime can ship the module without a working backend). Older runtimes fall back
 * to the `sqlite3` command line tool. Either way the database is opened read-only: Orca owns it,
 * and this plugin must never be the reason a write fails or a lock is held. Orca writes to these
 * files while the plugin reads, so a locked answer is retried briefly rather than reported.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export type Row = Record<string, unknown>;
type Database = { prepare(sql: string): { all(...params: unknown[]): Row[] }; exec(sql: string): unknown; close(): void };
type DatabaseSyncCtor = new (path: string, options?: { readOnly?: boolean }) => Database;

let builtin: DatabaseSyncCtor | null | undefined;

/** Proves `node:sqlite` works, not just that the module exists. */
async function nodeSqlite() {
  if (builtin !== undefined) return builtin;
  try {
    // A variable specifier keeps bundlers and older type checkers from resolving it eagerly.
    const name = "node:sqlite";
    const DatabaseSync = ((await import(name)) as { DatabaseSync?: DatabaseSyncCtor }).DatabaseSync;
    if (!DatabaseSync) return (builtin = null);
    const probe = new DatabaseSync(":memory:");
    probe.prepare("SELECT 1").all();
    probe.close();
    builtin = DatabaseSync;
  } catch {
    builtin = null;
  }
  return builtin;
}

/** SQL string literal for the CLI fallback, which takes no bound parameters. */
const literal = (value: unknown) =>
  typeof value === "number" ? String(value) : `'${String(value).replaceAll("'", "''")}'`;

const BUSY = /SQLITE_BUSY|database is locked|database table is locked/i;
/** Orca commits chat updates while the plugin polls; a locked read usually clears in milliseconds. */
const ATTEMPTS = 4;
const RETRY_MS = 60;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function attempt(path: string, sql: string, params: unknown[], DatabaseSync: DatabaseSyncCtor | null): Promise<Row[]> {
  if (DatabaseSync) {
    const db = new DatabaseSync!(path, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 2000");
      return db.prepare(sql).all(...params);
    } finally {
      db.close();
    }
  }
  let i = 0;
  const inlined = sql.replace(/\?/g, () => literal(params[i++]));
  const uri = `file:${path}?mode=ro`;
  const { stdout } = await run("sqlite3", ["-json", "-readonly", "-cmd", ".timeout 2000", uri, inlined], { maxBuffer: 64 * 1024 * 1024 });
  return stdout.trim() ? (JSON.parse(stdout) as Row[]) : [];
}

/** Runs one SELECT with `?` parameters and returns its rows as objects. */
export async function query(path: string, sql: string, params: unknown[] = []): Promise<Row[]> {
  const DatabaseSync = await nodeSqlite();
  let last: unknown;
  for (let n = 0; n < ATTEMPTS; n++) {
    try {
      return await attempt(path, sql, params, DatabaseSync);
    } catch (error) {
      last = error;
      // Only a lock is worth another try; anything else fails the same way again.
      if (n === ATTEMPTS - 1 || !BUSY.test(String((error as Error)?.message ?? error))) throw error;
      await sleep(RETRY_MS * (n + 1));
    }
  }
  throw last;
}

/** Which engine `query` will use, for the panel's About line and for bug reports. */
export async function engine(): Promise<string> {
  return (await nodeSqlite()) ? "node:sqlite" : "sqlite3 CLI";
}
