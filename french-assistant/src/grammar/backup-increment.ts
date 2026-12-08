import { createHash } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";

const block = 4096;
export const grammarDatabaseLimit = 12 * 1024 * 1024;
export const grammarDigest = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");

export function makeGrammarIncrement(before: Buffer, after: Buffer) {
  if (after.length > grammarDatabaseLimit)
    throw Error("Grammar database is too large.");
  const records: Buffer[] = [];
  const header = Buffer.alloc(4);
  header.writeUInt32BE(after.length);
  records.push(header);
  for (let offset = 0; offset < after.length; offset += block) {
    const next = after.subarray(offset, offset + block);
    if (next.equals(before.subarray(offset, offset + next.length))) continue;
    const position = Buffer.alloc(4);
    position.writeUInt32BE(offset);
    records.push(position, next);
  }
  return deflateSync(Buffer.concat(records));
}

export function applyGrammarIncrement(
  before: Buffer,
  increment: Buffer,
  expected: string,
) {
  const data = inflateSync(increment, {
    maxOutputLength: grammarDatabaseLimit + 16384,
  });
  const size = data.readUInt32BE(0);
  if (size > grammarDatabaseLimit)
    throw Error("Grammar increment is too large.");
  const result = Buffer.alloc(size);
  before.copy(result, 0, 0, Math.min(before.length, size));
  let last = -1;
  for (let i = 4; i < data.length;) {
    const offset = data.readUInt32BE(i);
    i += 4;
    const length = Math.min(block, size - offset);
    if (
      offset % block ||
      offset <= last ||
      length <= 0 ||
      i + length > data.length
    )
      throw Error("Invalid grammar increment.");
    data.copy(result, offset, i, i + length);
    last = offset;
    i += length;
  }
  if (grammarDigest(result) !== expected)
    throw Error("Grammar increment did not reproduce the expected database.");
  return result;
}
