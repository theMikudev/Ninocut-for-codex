/**
 * Minimal, dependency-free archive readers for release assets (ZIP and tar.gz).
 * Only used for small skill bundles and release payloads; files are returned as
 * buffers and callers enforce path containment before touching disk.
 */
import zlib from "node:zlib";

export type ArchiveEntry = { name: string; data: Buffer };

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/** Read every file entry from a ZIP archive (stored or deflate). */
export function readZip(buffer: Buffer): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a ZIP archive: end of central directory not found.");
  const fileCount = buffer.readUInt16LE(eocd + 10);
  let pointer = buffer.readUInt32LE(eocd + 16);
  for (let index = 0; index < fileCount; index += 1) {
    if (pointer + 46 > buffer.length || buffer.readUInt32LE(pointer) !== CENTRAL_SIGNATURE) {
      throw new Error("Corrupt ZIP archive: invalid central directory entry.");
    }
    const method = buffer.readUInt16LE(pointer + 10);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const localOffset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.subarray(pointer + 46, pointer + 46 + nameLength).toString("utf8");
    pointer += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new Error("Corrupt ZIP archive: invalid local header for " + name + ".");
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(start, start + compressedSize);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error("Unsupported ZIP compression method " + method + " for " + name + ".");
    entries.push({ name, data });
  }
  return entries;
}

/** Read every regular file entry from a gzip-compressed tar archive. */
export function readTarGz(buffer: Buffer): ArchiveEntry[] {
  const tar = zlib.gunzipSync(buffer);
  const entries: ArchiveEntry[] = [];
  let offset = 0;
  let longName: string | null = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const rawName = cString(header.subarray(0, 100));
    const prefix = cString(header.subarray(345, 500));
    const sizeText = cString(header.subarray(124, 136)).trim();
    const size = sizeText ? parseInt(sizeText, 8) : 0;
    const type = String.fromCharCode(header[156] || 0x30);
    const dataStart = offset + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (!Number.isFinite(size)) throw new Error("Corrupt tar archive: invalid entry size.");
    if (type === "L") {
      longName = data.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    const name = longName ?? (prefix ? prefix + "/" + rawName : rawName);
    longName = null;
    if (type !== "0" && type !== "\0") continue;
    entries.push({ name, data: Buffer.from(data) });
  }
  return entries;
}

function cString(bytes: Buffer): string {
  const end = bytes.indexOf(0);
  return (end >= 0 ? bytes.subarray(0, end) : bytes).toString("utf8");
}

/** Resolve an archive member path against a root, rejecting traversal. */
export function safeJoin(root: string, member: string, pathModule: { resolve: (...parts: string[]) => string; sep: string }): string | null {
  const normalized = member.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("\0")) return null;
  const parts = normalized.split("/");
  if (parts.some((part) => part === ".." || part === "." || part === "")) return null;
  if (parts.some((part) => /^[a-zA-Z]:$/.test(part))) return null;
  const target = pathModule.resolve(root, ...parts);
  const rootResolved = pathModule.resolve(root);
  if (target !== rootResolved && !target.startsWith(rootResolved + pathModule.sep)) return null;
  return target;
}
