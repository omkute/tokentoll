/* global console */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";

const gatewayUrl = (
  process.env.GATEWAY_URL ||
  process.env.GATEWAY_API_URL ||
  "http://gateway:3000"
).replace(/\/+$/, "");

const manifestPath = ".next/routes-manifest.json";
if (existsSync(manifestPath)) {
  try {
    const content = readFileSync(manifestPath, "utf8");
    const patched = content.replaceAll(
      /http:\/\/(?:127\.0\.0\.1|localhost|gateway):3000/g,
      gatewayUrl,
    );
    writeFileSync(manifestPath, patched);
    console.log(
      `[tokentoll-console] Configured upstream gateway destination: ${gatewayUrl}`,
    );
  } catch (err) {
    console.warn(
      "[tokentoll-console] Failed to update routes-manifest.json:",
      err,
    );
  }
}

const child = spawn(
  "bun",
  ["run", "next", "start", "-p", process.env.PORT || "3001"],
  {
    stdio: "inherit",
  },
);

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
