import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  FileSizeLimitError,
  readFileBounded,
  writeJsonFileAtomic,
} from "../src/domain/json-file-storage.js";

async function withTempDir<T>(
  run: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "tokentoll-files-"),
  );
  try {
    return await run(directory);
  } finally {
    await fs.chmod(directory, 0o700).catch(() => undefined);
    await fs.rm(directory, { recursive: true, force: true });
  }
}

describe("writeJsonFileAtomic", () => {
  test("writes a mode-0600 file with no temporary file left behind", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "data.json");

      await writeJsonFileAtomic(filePath, '{"value":1}\n');

      expect(await fs.readFile(filePath, "utf8")).toBe('{"value":1}\n');
      expect((await fs.stat(filePath)).mode & 0o777).toBe(0o600);
      expect(await fs.readdir(directory)).toEqual(["data.json"]);
    });
  });

  test("replaces an existing file atomically and resets its mode", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "data.json");
      await fs.writeFile(filePath, "prior", { mode: 0o644 });

      await writeJsonFileAtomic(filePath, '{"value":2}\n');

      expect(await fs.readFile(filePath, "utf8")).toBe('{"value":2}\n');
      expect((await fs.stat(filePath)).mode & 0o777).toBe(0o600);
      expect(await fs.readdir(directory)).toEqual(["data.json"]);
    });
  });

  test("preserves the prior file and removes the temporary file on failure", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "data.json");
      await writeJsonFileAtomic(filePath, "prior\n");
      await fs.chmod(directory, 0o500);

      try {
        await expect(writeJsonFileAtomic(filePath, "next\n")).rejects.toThrow();
      } finally {
        await fs.chmod(directory, 0o700);
      }

      expect(await fs.readFile(filePath, "utf8")).toBe("prior\n");
      expect(await fs.readdir(directory)).toEqual(["data.json"]);
    });
  });
});

describe("readFileBounded", () => {
  test("reads a file within the bound", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "data.json");
      await fs.writeFile(filePath, "12345", "utf8");

      expect(await readFileBounded(filePath, 5)).toBe("12345");
    });
  });

  test("returns undefined for a missing path", async () => {
    await withTempDir(async (directory) => {
      expect(
        await readFileBounded(path.join(directory, "missing.json"), 10),
      ).toBeUndefined();
    });
  });

  test("rejects a file over the bound without reading it into memory", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "data.json");
      await fs.writeFile(filePath, "123456", "utf8");

      await expect(readFileBounded(filePath, 5)).rejects.toBeInstanceOf(
        FileSizeLimitError,
      );
    });
  });

  test("rejects a path that is not a regular file", async () => {
    await withTempDir(async (directory) => {
      await expect(readFileBounded(directory, 10)).rejects.toThrow();
    });
  });
});
