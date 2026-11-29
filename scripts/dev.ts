import { existsSync } from "node:fs";

const procs = [
  Bun.spawn(["bun", "--watch", "src/server.ts"], {
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
  }),
];

if (existsSync("console/package.json")) {
  procs.push(
    Bun.spawn(["bun", "--cwd", "console", "run", "dev"], {
      stdout: "inherit",
      stderr: "inherit",
      stdin: "inherit",
    }),
  );
}

const stop = () => {
  for (const p of procs) {
    p.kill();
  }
  process.exit(0);
};

process.on("SIGINT", stop);
process.on("SIGTERM", stop);

await Promise.all(procs.map((p) => p.exited));
