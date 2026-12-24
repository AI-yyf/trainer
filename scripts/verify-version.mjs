import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const filename = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(filename), "..");

const REQUIRED_JSON_MANIFESTS = [
  "package.json",
  "package-lock.json",
  "extension/package-lock.json",
  "browser-extension/manifest.json",
];

const WORKSPACE_JSON_MANIFESTS = [
  "extension/webview/package.json",
  "extension/webview/package-lock.json",
  "packages/contract/package.json",
  "remote-extension/package.json",
];

function extractPyprojectProjectVersion(tomlText) {
  const projectBlock = tomlText.match(/(?:^|\n)\[project\][ \t]*\n([\s\S]*?)(?=\n\[|$)/);
  if (!projectBlock) return null;
  const match = projectBlock[1].match(/^version\s*=\s*"([^"]+)"/m);
  return match ? match[1] : null;
}

function extractCargoPackageVersion(tomlText) {
  const pkgBlock = tomlText.match(/(?:^|\n)\[package\][ \t]*\n([\s\S]*?)(?=\n\[|$)/);
  if (!pkgBlock) return null;
  const match = pkgBlock[1].match(/^version\s*=\s*"([^"]+)"/m);
  return match ? match[1] : null;
}

function extractSidecarVersion(pyText) {
  const match = pyText.match(/^SIDECAR_VERSION\s*=\s*["']([^"']+)["']/m);
  return match ? match[1] : null;
}

export function verifyProductVersion({ repoRoot = root, ref = process.env.GITHUB_REF ?? "" } = {}) {
  const isRealRepo = path.resolve(repoRoot) === root;
  const product = JSON.parse(fs.readFileSync(path.join(repoRoot, "extension/package.json"), "utf8"));
  const errors = [];
  const checkedTargets = ["extension/package.json"];

  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(product.version)) {
    errors.push("Extension product version is not a valid release version.");
  }

  for (const name of REQUIRED_JSON_MANIFESTS) {
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, name), "utf8"));
    checkedTargets.push(name);
    if (manifest.version !== product.version) errors.push(`${name} version differs from extension/package.json.`);
    if (manifest.packages?.[""] && manifest.packages[""].version !== product.version) {
      errors.push(`${name} root package version differs from extension/package.json.`);
    }
  }

  for (const name of WORKSPACE_JSON_MANIFESTS) {
    const full = path.join(repoRoot, name);
    if (!fs.existsSync(full)) {
      if (isRealRepo) errors.push(`Missing expected workspace manifest: ${name}.`);
      continue;
    }
    const manifest = JSON.parse(fs.readFileSync(full, "utf8"));
    checkedTargets.push(name);
    if (manifest.version !== product.version) errors.push(`${name} version differs from extension/package.json.`);
    if (manifest.packages?.[""] && manifest.packages[""].version !== product.version) {
      errors.push(`${name} root package version differs from extension/package.json.`);
    }
  }

  const pyprojectPath = path.join(repoRoot, "server/pyproject.toml");
  if (fs.existsSync(pyprojectPath)) {
    checkedTargets.push("server/pyproject.toml");
    const pyVersion = extractPyprojectProjectVersion(fs.readFileSync(pyprojectPath, "utf8"));
    if (pyVersion !== product.version) {
      errors.push(`server/pyproject.toml [project].version (${pyVersion ?? "missing"}) differs from extension/package.json (${product.version}).`);
    }
  } else if (isRealRepo) {
    errors.push("Missing expected Python manifest: server/pyproject.toml.");
  }

  const cargoPath = path.join(repoRoot, "tools/trainer-win-sandbox/Cargo.toml");
  if (fs.existsSync(cargoPath)) {
    checkedTargets.push("tools/trainer-win-sandbox/Cargo.toml");
    const cargoVersion = extractCargoPackageVersion(fs.readFileSync(cargoPath, "utf8"));
    if (cargoVersion !== product.version) {
      errors.push(`tools/trainer-win-sandbox/Cargo.toml [package].version (${cargoVersion ?? "missing"}) differs from extension/package.json (${product.version}).`);
    }
  } else if (isRealRepo) {
    errors.push("Missing expected Rust sandbox manifest: tools/trainer-win-sandbox/Cargo.toml.");
  }

  const sidecarVersionPath = path.join(repoRoot, "server/app/platform/version.py");
  if (fs.existsSync(sidecarVersionPath)) {
    checkedTargets.push("server/app/platform/version.py");
    const sidecarVersion = extractSidecarVersion(fs.readFileSync(sidecarVersionPath, "utf8"));
    if (sidecarVersion !== product.version) {
      errors.push(`server/app/platform/version.py SIDECAR_VERSION (${sidecarVersion ?? "missing"}) differs from extension/package.json (${product.version}).`);
    }
  } else if (isRealRepo) {
    errors.push("Missing expected Sidecar version module: server/app/platform/version.py.");
  }

  for (const name of fs.readdirSync(repoRoot).filter((entry) => /^README(?:_[\w-]+)?\.md$/.test(entry))) {
    const text = fs.readFileSync(path.join(repoRoot, name), "utf8");
    if (!text.includes(`badge/source-v${product.version}-`)) {
      errors.push(`${name} source badge differs from the product version.`);
    }
  }

  if (ref.startsWith("refs/tags/") && ref !== `refs/tags/v${product.version}`) {
    errors.push(`Tag ${ref.slice("refs/tags/".length)} differs from product v${product.version}.`);
  }
  if (isRealRepo && !ref.startsWith("refs/tags/")) {
    try {
      const tagCommit = execFileSync(
        "git",
        ["rev-parse", "--verify", "--quiet", `refs/tags/v${product.version}^{commit}`],
        { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      ).trim();
      const headCommit = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (tagCommit && headCommit && tagCommit !== headCommit) {
        errors.push(
          `Product version ${product.version} matches already-released tag v${product.version}, but HEAD has diverged; bump candidate version.`,
        );
      }
    } catch {
      // Tag does not exist yet (expected for an unreleased candidate version).
    }
  }

  if (errors.length) {
    throw new Error(`Product version gate failed:\n${errors.map((error) => `- ${error}`).join("\n")}`);
  }
  return { version: product.version, source: "extension/package.json", checkedTargets, ref };
}

if (process.argv[1] && path.resolve(process.argv[1]) === filename) {
  const report = verifyProductVersion();
  console.log(`Product version verified: ${report.version} across ${report.checkedTargets.length} manifests/sources (${report.source}).`);
}
