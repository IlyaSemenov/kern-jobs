// Test helper of a private temporary PostgreSQL cluster, for a test that needs settings or a restart that the test database does not allow.

import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Private temporary PostgreSQL cluster, which `startTemporaryCluster` starts. */
export interface TemporaryCluster {
  /** URL of the database `kern_jobs` of the cluster, as the superuser `postgres` without a password. */
  url: string
  /** Directory of the cluster, where a test may keep files of its own. */
  dir: string
  /** Restarts the server by `pg_ctl restart` in a shutdown mode, and returns once it accepts connections. */
  restart(mode: "smart" | "fast" | "immediate"): void
  /** Stops the server at once and deletes the directory of the cluster. */
  stop(): void
}

/** Runs a command and throws its standard error when it fails. */
function run(cmd: string[]): void {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" })
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${r.stderr.toString()}`)
}

/**
 * Creates a cluster from the binaries in `PG_BIN`, or in `pg_config --bindir` when it is not set, starts it on a port of localhost with the settings, and creates the database `kern_jobs` in it.
 * When a step fails, it tries to stop the server, if it tried to start it, and throws with the directory, which it keeps for its log.
 * Give each test file that starts a cluster a port of its own.
 */
export function startTemporaryCluster(
  port: number,
  settings: Readonly<Record<string, string | number>> = {},
): TemporaryCluster {
  const bin =
    process.env.PG_BIN ?? Bun.spawnSync(["pg_config", "--bindir"]).stdout.toString().trim()
  const dir = mkdtempSync(join(tmpdir(), "kern-jobs-cluster-"))
  const data = join(dir, "data")
  const pgCtl = (...args: string[]) =>
    run([`${bin}/pg_ctl`, "-D", data, "-l", join(dir, "server.log"), "-w", ...args])
  const options = Object.entries({ port, listen_addresses: "127.0.0.1", ...settings })
    .map(([name, value]) => `-c ${name}=${value}`)
    .join(" ")
  let starting = false
  try {
    run([`${bin}/initdb`, "-D", data, "-A", "trust", "-U", "postgres"])
    starting = true
    pgCtl("-o", `-k ${dir} ${options}`, "start")
    run([`${bin}/createdb`, "-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "kern_jobs"])
  } catch (error) {
    if (starting) {
      try {
        pgCtl("-m", "immediate", "stop")
      } catch {}
    }
    throw new Error(`The temporary cluster in ${dir} failed to start`, { cause: error })
  }
  return {
    url: `postgres://postgres@127.0.0.1:${port}/kern_jobs`,
    dir,
    restart: mode => pgCtl("-m", mode, "restart"),
    stop() {
      pgCtl("-m", "immediate", "stop")
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
