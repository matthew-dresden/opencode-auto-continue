import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Contract for scripts/security/install-hooks.sh (the package.json "prepare"
// hook), in the order the script evaluates its branches:
//
//   No .git directory (the packed/install context: npm publish from a packed
//     copy, git-dependency installs) -> clean deterministic skip regardless
//     of CI; gitleaks is a consumer-side scanner the packed copy does not
//     need.
//   CI=true (GitHub Actions sets it natively; a runner checkout carries
//     .git) -> clean deterministic skip; runners never need gitleaks for
//     `npm ci`/`npm pack` to succeed. The security workflow provisions its
//     own pinned gitleaks and stays the enforcement plane.
//   .git present, CI unset (developer checkout) -> behavior unchanged: hooks
//     installed, gitleaks still hard-required.
//
// The sandbox below gives every row an isolated HOME. Rows that must reach a
// later branch `git init` their working directory first; a stray
// `git config core.hooksPath` outside a git repo would fail loudly instead
// of silently mutating state, so exit 0 in a directory without .git is
// itself proof the .git branch skipped the install.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installer = path.join(repoRoot, "scripts", "security", "install-hooks.sh");

// A PATH that carries a git toolchain but no gitleaks: gitleaks lives in the
// Homebrew prefix on dev machines and is absent from GitHub runners.
const noGitleaksPath = "/usr/bin:/bin";

const gitleaksDir = (() => {
  try {
    return path.dirname(execFileSync("/usr/bin/which", ["gitleaks"], { encoding: "utf8" }).trim());
  } catch {
    return null;
  }
})();

function makeScratch(label) {
  return mkdtempSync(path.join(tmpdir(), `install-hooks-${label}-`));
}

// A scratch that passes the .git guard: the checkout/dev context.
function makeCheckout(label) {
  const cwd = makeScratch(label);
  execFileSync("git", ["init", "--quiet", cwd], { cwd });
  return cwd;
}

function runInstaller({ extraEnv = {}, withGitleaks = false, cwd }) {
  const home = mkdtempSync(path.join(tmpdir(), "install-hooks-home-"));
  const gitleaksPrefix = withGitleaks && gitleaksDir ? `${gitleaksDir}:` : "";
  try {
    return spawnSync("bash", [installer], {
      cwd,
      env: {
        ...extraEnv,
        PATH: `${gitleaksPrefix}${noGitleaksPath}`,
        HOME: home,
      },
      encoding: "utf8",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("prepare installer skips the packed/install context (no .git) even with CI unset", () => {
  const cwd = makeScratch("packed");
  try {
    // CI deliberately unset: with the skip firing anyway in a directory
    // without .git, only the .git branch can be the one that skipped.
    const result = runInstaller({ cwd });
    assert.equal(
      result.status,
      0,
      `expected clean skip, got status ${result.status}; stderr: ${result.stderr}`,
    );
    assert.match(result.stdout, /no \.git directory/);
    assert.match(result.stdout, /hooks plane is skipped/);
    assert.doesNotMatch(result.stdout, /skipping git hooks install/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("prepare installer skips cleanly under CI=true without gitleaks (checkout context)", () => {
  const cwd = makeCheckout("ci");
  try {
    const result = runInstaller({ extraEnv: { CI: "true" }, cwd });
    assert.equal(
      result.status,
      0,
      `expected clean skip, got status ${result.status}; stderr: ${result.stderr}`,
    );
    assert.match(result.stdout, /skipping git hooks install/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("prepare installer still fails loudly without gitleaks when CI is unset (checkout context)", () => {
  const cwd = makeCheckout("dev");
  try {
    const result = runInstaller({ cwd });
    assert.notEqual(result.status, 0, "developer checkouts must hard-require gitleaks");
    assert.match(result.stderr, /gitleaks is not on PATH/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("prepare installer keeps developer behavior: hooks installed with gitleaks present", { skip: gitleaksDir === null ? "gitleaks not installed on this machine" : false }, () => {
  const cwd = makeCheckout("parity");
  try {
    const result = runInstaller({ withGitleaks: true, cwd });
    assert.equal(
      result.status,
      0,
      `expected hooks install to succeed, got status ${result.status}; stderr: ${result.stderr}`,
    );
    assert.match(result.stdout, /Hooks installed/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
