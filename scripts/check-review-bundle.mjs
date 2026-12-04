import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const client = ".svelte-kit/output/client";
const manifestPath = join(client, ".vite/manifest.json");
const threeBudget = 200 * 1024;

if (!existsSync(manifestPath)) {
  console.error(`Missing ${manifestPath}. Run npm run build first.`);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const entries = Object.entries(manifest);
const reachable = new Set();
const pending = entries
  .filter(([, chunk]) => chunk.isEntry)
  .map(([key]) => key);

if (pending.length === 0) {
  console.error("The Vite client manifest has no entry chunks.");
  process.exit(1);
}

while (pending.length > 0) {
  const key = pending.pop();
  if (reachable.has(key)) continue;
  reachable.add(key);
  pending.push(...(manifest[key].imports ?? []));
}

const found = { three: new Set(), "html-to-image": new Set() };
const staticFiles = new Set(Array.from(reachable, (key) => manifest[key].file));
const scanned = new Map();

for (const [key, { src, name, file }] of entries) {
  if (!file.endsWith(".js")) continue;
  if (!scanned.has(file)) scanned.set(file, readFileSync(join(client, file)));
  const bytes = scanned.get(file);
  const identity = [key, src, name].join(" ");

  // Rollup can fold dependency modules into a chunk whose manifest lists only its entry source.
  if (
    /node_modules\/three\//.test(identity) ||
    bytes.includes("Three.js Authors")
  ) {
    found.three.add(file);
  }
  if (
    identity.includes("html-to-image") ||
    (bytes.includes("application/vnd.ms-fontobject") &&
      bytes.includes("Failed to fetch resource:"))
  ) {
    found["html-to-image"].add(file);
  }
}

for (const [dependency, files] of Object.entries(found)) {
  if (files.size === 0) {
    console.error(`No client chunk found for ${dependency}.`);
    process.exitCode = 1;
  }

  for (const file of files) {
    const bytes = scanned.get(file);
    const gzipBytes = gzipSync(bytes, { level: 9 }).length;
    const isStatic = staticFiles.has(file);
    console.log(
      `${dependency} ${file} | raw ${bytes.length} B | gzip ${gzipBytes} B | statically reachable ${isStatic ? "yes" : "no"}`,
    );
    if (isStatic || (dependency === "three" && gzipBytes > threeBudget)) {
      console.error(
        isStatic
          ? `${file} is statically reachable from a client entry.`
          : `${file} exceeds the ${threeBudget} B gzip budget.`,
      );
      process.exitCode = 1;
    }
  }
}
