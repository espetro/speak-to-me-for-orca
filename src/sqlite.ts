/**
 * Read-only queries against Orca's own SQLite files.
 *
 * Node's built-in `node:sqlite` is used when the worker's Node has it (22.5+). Older runtimes fall
 * back to the `sqlite3` command line tool. Either way the database is opened read-only: Orca owns
 * it, and this plugin must never be the reason a write fails or a lock is held.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export type Row = Record<string, unknown>;
type Database = { prepare(sql: string): { all(...params: unknown[]): Row[] }; close(): void };

let builtin: (new (path: string, options: { readOnly: boolean }) => Database) | null | undefined;

async function nodeSqlite() {
  if (builtin !== undefined) return builtin;
  try {
    // A variable specifier keeps bundlers and older type checkers from resolving it eagerly.
    const name = "node:sqlite";
    builtin = ((await import(name)) as { DatabaseSync: typeof builtin }).DatabaseSync ?? null;
  } catch {
    builtin = null;
  }
  return builtin;
}

/** SQL string literal for the CLI fallback, which takes no bound parameters. */
const literal = (value: unknown) =>
  typeof value === "number" ? String(value) : `'${String(value).replaceAll("'", "''")}'`;

/** Runs one SELECT with `?` parameters and returns its rows as objects. */
export async function query(path: string, sql: string, params: unknown[] = []): Promise<Row[]> {
  const DatabaseSync = await nodeSqlite();
  if (DatabaseSync) {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db.prepare(sql).all(...params);
    } finally {
      db.close();
    }
  }
  let i = 0;
  const inlined = sql.replace(/\?/g, () => literal(params[i++]));
  const uri = `file:${path}?mode=ro`;
  const { stdout } = await run("sqlite3", ["-json", "-readonly", uri, inlined], { maxBuffer: 64 * 1024 * 1024 });
  return stdout.trim() ? (JSON.parse(stdout) as Row[]) : [];
}

/** Which engine `query` will use, for the panel's About line and for bug reports. */
export async function engine(): Promise<string> {
  return (await nodeSqlite()) ? "node:sqlite" : "sqlite3 CLI";
}
