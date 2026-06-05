import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { execSync } from "node:child_process";
import { join } from "node:path";

const pkgDir = join(process.cwd(), ".vendor", "devex-framework");
const distEntry = join(pkgDir, "dist", "index.js");
const pkgJsonPath = join(pkgDir, "package.json");
const tsconfigPath = join(pkgDir, "tsconfig.json");

if (!existsSync(pkgJsonPath)) {
  console.warn(
    "skip: @luicruz01/devex-framework not vendored (run npm install again)"
  );
  process.exit(0);
}

// Patch package.json: remove "type":"module", add "require" export condition
const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
let patched = false;
if (pkg.type === "module") {
  delete pkg.type;
  patched = true;
}
if (!pkg.exports?.["."]?.require) {
  pkg.exports ??= {};
  pkg.exports["."] ??= {};
  pkg.exports["."].require = "./dist/index.js";
  patched = true;
}
if (patched) {
  writeFileSync(pkgJsonPath, JSON.stringify(pkg, null, 2) + "\n");
}

// Patch tsconfig: switch to CommonJS so ts-node / CDK CJS loader can consume it
const tsconfig = JSON.parse(readFileSync(tsconfigPath, "utf8"));
if (
  tsconfig.compilerOptions?.module !== "CommonJS" ||
  tsconfig.compilerOptions?.moduleResolution !== "Node"
) {
  tsconfig.compilerOptions.module = "CommonJS";
  tsconfig.compilerOptions.moduleResolution = "Node";
  writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2) + "\n");
  // Dist built from ESM config is now stale — force a clean rebuild
  const distDir = join(pkgDir, "dist");
  if (existsSync(distDir)) rmSync(distDir, { recursive: true, force: true });
}

if (existsSync(distEntry)) {
  process.exit(0);
}

console.log("Building @luicruz01/devex-framework (CJS mode)...");
execSync("npm install && npm run build", {
  cwd: pkgDir,
  stdio: "inherit",
});
