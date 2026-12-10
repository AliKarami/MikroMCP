import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Document, isMap, parseDocument, visit } from "yaml";
import { RouterRegistry } from "../config/router-registry.js";

/** One device as it is written under `routers:` in routers.yaml. */
export interface DeviceEntry {
  host: string;
  port: number;
  deviceType?: "swos";
  tls?: { enabled: boolean; rejectUnauthorized: boolean; fingerprint?: string };
  credentials:
    | { source: "env"; envPrefix: string }
    | { source: "command"; username: string; passwordCommand: string[] };
  tags: string[];
  rosVersion?: string;
}

function load(path: string): Document {
  if (!existsSync(path)) return new Document({ routers: {} });
  const doc = parseDocument(readFileSync(path, "utf-8"));
  if (doc.errors.length > 0) {
    throw new Error(`Cannot parse ${path}: ${doc.errors[0].message}`);
  }
  if (doc.contents === null) return new Document({ routers: {} });
  if (!isMap(doc.get("routers"))) {
    if (doc.has("routers")) throw new Error(`${path}: "routers" is not a mapping`);
    doc.set("routers", doc.createNode({}));
  }
  return doc;
}

/** The ids under `routers:` in the file at `path`, in file order; none if it does not exist. */
export function deviceIds(path: string): string[] {
  const data = load(path).toJS() as { routers?: Record<string, unknown> | null };
  return Object.keys(data.routers ?? {});
}

/**
 * Validate the edited document with the server's own schema, then replace the
 * file. Writing to a temporary file first means a failed check or a crash
 * never leaves a half-written routers.yaml behind.
 */
function save(path: string, doc: Document): void {
  RouterRegistry.validate(doc.toJS(), `for ${path}`);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, doc.toString());
  renameSync(tmp, path);
}

/**
 * Add `entry` as `routers.<id>`, or replace it, keeping every other device,
 * comment and the file's formatting.
 */
export function putDevice(path: string, id: string, entry: DeviceEntry): void {
  const doc = load(path);
  const node = doc.createNode(entry);
  visit(node, {
    Scalar(key, scalar) {
      if (key !== "key" && typeof scalar.value === "string") scalar.type = "QUOTE_DOUBLE";
    },
    Seq(_, seq) {
      seq.flow = true;
    },
  });
  doc.setIn(["routers", id], node);
  save(path, doc);
}

/** Remove `routers.<id>`. Returns false when there is no such device. */
export function deleteDevice(path: string, id: string): boolean {
  const doc = load(path);
  if (!doc.hasIn(["routers", id])) return false;
  doc.deleteIn(["routers", id]);
  save(path, doc);
  return true;
}
