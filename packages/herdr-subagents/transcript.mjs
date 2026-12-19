import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

const CHUNK_SIZE = 64 * 1024;
const ANCHOR_SIZE = 64;

export async function openArtifact(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("Not a regular file");
    return { file, stat };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export class TranscriptTail {
  #offset = 0;
  #identity;
  #mtime;
  #anchor = Buffer.alloc(0);
  #pending = "";
  #decoder = new StringDecoder("utf8");

  async read(path, final = false) {
    let artifact;
    try {
      artifact = await openArtifact(path);
    } catch (error) {
      if (error.code === "ENOENT") return {};
      throw error;
    }
    const { file, stat } = artifact;
    try {
      const identity = `${stat.dev}:${stat.ino}`;
      let restarted = this.#offset > 0 && (identity !== this.#identity || stat.size < this.#offset);
      if (!restarted && this.#anchor.length && stat.mtimeMs !== this.#mtime) {
        // A retry can truncate and regrow the same inode between reads.
        const anchor = Buffer.alloc(this.#anchor.length);
        const { bytesRead } = await file.read(anchor, 0, anchor.length, this.#offset - anchor.length);
        restarted = bytesRead !== anchor.length || !anchor.equals(this.#anchor);
      }
      if (restarted) {
        this.#offset = 0;
        this.#anchor = Buffer.alloc(0);
        this.#pending = "";
        this.#decoder = new StringDecoder("utf8");
      }
      this.#identity = identity;
      this.#mtime = stat.mtimeMs;
      const size = Math.min(CHUNK_SIZE, stat.size - this.#offset);
      if (size > 0) {
        const buffer = Buffer.allocUnsafe(size);
        const { bytesRead } = await file.read(buffer, 0, size, this.#offset);
        const data = buffer.subarray(0, bytesRead);
        this.#offset += bytesRead;
        if (bytesRead > 0) {
          this.#anchor = Buffer.concat([this.#anchor, data.subarray(-ANCHOR_SIZE)]).subarray(-ANCHOR_SIZE);
          this.#pending += this.#decoder.write(data);
        }
      }
      const more = this.#offset < stat.size;
      if (final && !more) {
        this.#pending += this.#decoder.end();
        this.#decoder = new StringDecoder("utf8");
      }
      const split =
        (final && !more) || this.#pending.length > CHUNK_SIZE
          ? this.#pending.length
          : this.#pending.lastIndexOf("\n") + 1;
      const text = this.#pending.slice(0, split);
      this.#pending = this.#pending.slice(split);
      return { text, more, restarted };
    } finally {
      await file.close();
    }
  }
}
