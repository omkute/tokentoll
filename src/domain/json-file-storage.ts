import { randomBytes as secureRandomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

export class FileSizeLimitError extends Error {
  constructor() {
    super("File exceeds the configured size limit");
    this.name = "FileSizeLimitError";
  }
}

export class FileReadError extends Error {
  constructor() {
    super("Path is not a readable file");
    this.name = "FileReadError";
  }
}

function isErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

/**
 * Reads a regular file with a hard byte bound. Returns `undefined` when the
 * path does not exist; every other failure is thrown without exposing the
 * path or contents.
 */
export async function readFileBounded(
  filePath: string,
  maxBytes: number,
): Promise<string | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(filePath, "r");
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new FileReadError();
    }
    if (stat.size > maxBytes) {
      throw new FileSizeLimitError();
    }

    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      );
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > maxBytes) {
      throw new FileSizeLimitError();
    }
    return buffer.subarray(0, offset).toString("utf8");
  } catch (error) {
    if (isErrorWithCode(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function syncDirectoryBestEffort(directory: string): Promise<void> {
  let dirHandle: fs.FileHandle | undefined;
  try {
    dirHandle = await fs.open(directory, "r");
    await dirHandle.sync();
  } catch {
    // Directory fsync is unsupported on some platforms/filesystems (e.g., EINVAL/ENOTSUP/EISDIR/EPERM).
  } finally {
    await dirHandle?.close().catch(() => undefined);
  }
}

/**
 * Writes a complete payload through a mode-0600 sibling temporary file,
 * flushes it, atomically renames it over the target, and best-effort flushes
 * the parent directory. A failure before rename leaves the prior file
 * untouched and removes the temporary file.
 */
export async function writeJsonFileAtomic(
  filePath: string,
  payload: string,
  randomBytes: (size: number) => Buffer = secureRandomBytes,
): Promise<void> {
  const directory = path.dirname(filePath);
  const baseName = path.basename(filePath);
  const tempPath = path.join(
    directory,
    `.${baseName}.${randomBytes(8).toString("hex")}.tmp`,
  );

  let handle: fs.FileHandle | undefined;
  let renamed = false;
  try {
    handle = await fs.open(tempPath, "wx", 0o600);
    await handle.writeFile(payload, "utf8");
    await handle.chmod(0o600);
    await handle.sync();
    await handle.close();
    handle = undefined;

    await fs.chmod(tempPath, 0o600);
    await fs.rename(tempPath, filePath);
    renamed = true;
  } finally {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    if (!renamed) {
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
    }
  }

  await syncDirectoryBestEffort(directory);
}
