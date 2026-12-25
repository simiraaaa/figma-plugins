/**
 * Local Bridge から届いた ZIP の読み取り。
 * プラグインの zip.ts が作る無圧縮 ZIP だけを読む。
 */
import path from "node:path";
import { crc32 } from "node:zlib";

export interface ZipFile {
  name: string;
  data: Uint8Array;
}

export function readStoredZip(bytes: Uint8Array): ZipFile[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = bytes.length - 22;
  if (eocd < 0 || view.getUint32(eocd, true) !== 0x06054b50) {
    throw new Error("ZIP の終端 (EOCD) が見つからない");
  }
  const count = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const files: ZipFile[] = [];
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(pos, true) !== 0x02014b50) throw new Error("ZIP の中央ディレクトリが壊れている");
    const method = view.getUint16(pos + 10, true);
    const crc = view.getUint32(pos + 16, true);
    const size = view.getUint32(pos + 20, true);
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLength));
    if (method !== 0) throw new Error(`無圧縮でないエントリは読めない: ${name}`);
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const data = bytes.subarray(start, start + size);
    if (data.length !== size || crc32(data) !== crc) throw new Error(`CRC が合わない: ${name}`);
    files.push({ name, data });
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

/** ZIP 内のパスを dir の下の実パスにする。dir の外を指すパスは throw */
export function entryPath(dir: string, name: string): string {
  const resolved = path.resolve(dir, name);
  if (!resolved.startsWith(path.resolve(dir) + path.sep)) {
    throw new Error(`展開先の外を指すパス: ${name}`);
  }
  return resolved;
}
