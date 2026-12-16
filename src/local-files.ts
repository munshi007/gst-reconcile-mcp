/** Local mode only: read the user's own files from disk. Never used by the hosted server. */

import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, resolve } from "node:path";
import { ParseError } from "./lib/money.js";

export const LOCAL_MAX_BYTES = 150_000_000;
const ALLOWED_EXT = new Set([".json", ".csv", ".tsv", ".txt"]);

/** Read one data file. Error messages name the path the user gave but never echo file contents. */
export function readLocalFile(input: string, role: string): string {
  if (typeof input !== "string" || input.trim() === "" || input.includes("\0")) {
    throw new ParseError(`${role}: give the path of a file.`);
  }
  const expanded = input.startsWith("~/") ? resolve(homedir(), input.slice(2)) : input;
  const abs = resolve(expanded);
  const ext = extname(abs).toLowerCase();
  if (!ALLOWED_EXT.has(ext)) {
    throw new ParseError(`${role}: only .json, .csv, .tsv or .txt files are read (got "${ext || "no extension"}"). Export the file as CSV or JSON first.`);
  }
  let real: string;
  try {
    real = realpathSync(abs);
  } catch {
    throw new ParseError(`${role}: file not found: ${abs}`);
  }
  // a symlink must not smuggle in a file of another type
  if (!ALLOWED_EXT.has(extname(real).toLowerCase())) {
    throw new ParseError(`${role}: ${abs} points to a file type that is not read.`);
  }
  const st = statSync(real);
  if (!st.isFile()) throw new ParseError(`${role}: not a regular file: ${abs}`);
  if (st.size > LOCAL_MAX_BYTES) throw new ParseError(`${role}: file is larger than ${LOCAL_MAX_BYTES / 1_000_000} MB.`);
  try {
    return readFileSync(real, "utf8").replace(/^\uFEFF/, "");
  } catch {
    throw new ParseError(`${role}: could not read ${abs} (permission denied?).`);
  }
}
