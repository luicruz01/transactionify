import { execSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const REPO = "https://github.com/luicruz01/devex-platform.git";
const BRANCH = "main";
const vendorDir = join(process.cwd(), ".vendor", "devex-framework");
const marker = join(vendorDir, "package.json");

if (existsSync(marker)) {
  process.exit(0);
}

const tmpDir = join(process.cwd(), ".vendor", ".devex-platform-src");

mkdirSync(join(process.cwd(), ".vendor"), { recursive: true });
if (existsSync(tmpDir)) {
  rmSync(tmpDir, { recursive: true, force: true });
}

console.log("Vendoring @luicruz01/devex-framework from devex-platform...");
execSync(
  `git clone --depth 1 --branch ${BRANCH} --filter=blob:none --sparse ${REPO} ${tmpDir}`,
  { stdio: "inherit" }
);
execSync("git sparse-checkout set framework", {
  cwd: tmpDir,
  stdio: "inherit",
});

if (existsSync(vendorDir)) {
  rmSync(vendorDir, { recursive: true, force: true });
}
mkdirSync(vendorDir, { recursive: true });
execSync(`cp -R framework/. ${vendorDir}/`, { cwd: tmpDir, stdio: "inherit" });
rmSync(tmpDir, { recursive: true, force: true });
