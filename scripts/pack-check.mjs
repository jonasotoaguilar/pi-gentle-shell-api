// Fails when the tarball ships anything but dist/, package.json and the standard
// npm extras, or when the package declares a runtime dependency.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { encoding: "utf8" }));
const paths = pack.files.map((file) => file.path);
const allowed = (path) => path.startsWith("dist/") || ["package.json", "README.md", "LICENSE"].includes(path);
const stray = paths.filter((path) => !allowed(path));
const problems = [];
if (!paths.some((path) => path.startsWith("dist/") && path.endsWith(".js"))) problems.push("no dist/*.js in the tarball");
if (!paths.some((path) => path.startsWith("dist/") && path.endsWith(".d.ts"))) problems.push("no dist/*.d.ts in the tarball");
if (stray.length > 0) problems.push(`unexpected files in the tarball: ${stray.join(", ")}`);
const manifest = JSON.parse(readFileSync("package.json", "utf8"));
if (Object.keys(manifest.dependencies ?? {}).length > 0) problems.push("package.json declares runtime dependencies");
if (problems.length > 0) {
	console.error(problems.join("\n"));
	process.exit(1);
}
console.log(`pack ok: ${paths.length} files (${paths.join(", ")})`);
