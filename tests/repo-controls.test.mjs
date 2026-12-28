// Repository controls: CODEOWNERS, the pull request template's verdict gate, the
// README "Repository controls" section, the shape of the actionlint workflow,
// the verdict gate's required-checks input mirror, and the every-workflow
// uses: pin check.
//
// These are plain file assertions (no mocks): each test reads the real files in
// the working tree, so deleting or weakening a control fails here.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const codeownersPath = path.join(repoRoot, ".github", "CODEOWNERS");
const templatePath = path.join(repoRoot, ".github", "PULL_REQUEST_TEMPLATE.md");
const workflowDir = path.join(repoRoot, ".github", "workflows");
const workflowPath = path.join(workflowDir, "actionlint.yml");
const readmePath = path.join(repoRoot, "README.md");

/** The one account that owns every path in this repository. */
const owner = "@matthew-dresden";

/** Paths whose changes must always route to the owner through an explicit CODEOWNERS rule. */
const guardedPaths = [
  "/.github/",
  "/.gitleaks.toml",
  "/githooks/",
  "/scripts/security/",
  "/scripts/",
  "/ci/",
  "/package.json",
];

const fillInLabels = ["Head sha:", "CI run (exact head):", "Panel started:", "Judge session ids:"];
const judges = ["code", "test", "doc", "security", "changes-manifest"];

/**
 * Every job or check name documented as reported on a pull request, by workflow file.
 * The "reported checks match the workflows" tests assert this list equals what the workflow
 * files define, so it cannot drift from reality.
 */
const reportedChecks = [
  { check: "pr-title", file: "ci.yml" },
  { check: "lint", file: "ci.yml" },
  { check: "build", file: "ci.yml" },
  { check: "test", file: "ci.yml" },
  { check: "license-check", file: "ci.yml" },
  { check: "tarball-check", file: "ci.yml" },
  { check: "version-immutability", file: "ci.yml" },
  { check: "gitleaks full-history scan", file: "security.yml" },
  { check: "actionlint", file: "actionlint.yml" },
  { check: "enable-automerge", file: "automerge.yml" },
  { check: "dependabot-auto-merge", file: "dependabot-auto-merge.yml" },
  { check: "emit-release-dispatch", file: "dependabot-auto-merge.yml" },
  { check: "verdict-gate", file: "verdict-gate.yml" },
];

/** SHA-256 of the pinned actionlint v1.7.12 linux_amd64 release tarball. */
const actionlintSha256 = "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8";
const verifyLine = 'echo "${ACTIONLINT_SHA256}  actionlint.tgz" | sha256sum -c -';

/** Parses CODEOWNERS into ordered { pattern, owners } rules, skipping blanks and comments. */
function parseCodeowners() {
  return readFileSync(codeownersPath, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [pattern = "", ...owners] = line.split(/\s+/);
      return { pattern, owners };
    });
}

/** Returns the body of the `## heading` section up to the next `## ` heading. */
function section(markdown, heading) {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start === -1) return "";
  const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

/** Returns the checklist item (first line plus indented continuation lines) matching `opener`. */
function bullet(block, opener) {
  const lines = block.split("\n");
  const start = lines.findIndex((line) => opener.test(line));
  if (start === -1) return "";
  const end = lines.findIndex((line, index) => index > start && !/^\s+\S/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

/** Normalizes a CODEOWNERS pattern to the repo-relative path it names. */
function repoRelative(pattern) {
  return pattern.replace(/^\//, "").replace(/\/$/, "");
}

/** Lines that are neither blank nor comments. */
function code(lines) {
  return lines.filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));
}

/** Lines of the top-level `key:` block of a workflow, up to the next top-level key. */
function topLevelBlock(workflow, key) {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line.trimEnd() === `${key}:`);
  if (start === -1) return [];
  const end = lines.findIndex((line, index) => index > start && /^[^\s#]/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

/** Reads a workflow file from .github/workflows. */
function readWorkflowFile(file) {
  return readFileSync(path.join(workflowDir, file), "utf8");
}

/** Lines of one job (`  id:` up to the next job), comments included. */
function jobLinesOf(workflow, id) {
  const jobs = topLevelBlock(workflow, "jobs");
  const start = jobs.findIndex((line) => line.trimEnd() === `  ${id}:`);
  if (start === -1) return [];
  const end = jobs.findIndex((line, index) => index > start && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line));
  return jobs.slice(start + 1, end === -1 ? undefined : end);
}

/** The raw text blocks of one job's steps. */
function stepsOf(jobLines) {
  const body = jobLines.join("\n");
  const stepsAt = body.search(/^ {4}steps:\s*$/m);
  if (stepsAt === -1) return [];
  return body
    .slice(stepsAt)
    .split(/^ {6}- /m)
    .slice(1);
}

/** Non-comment lines that set `if:` or `continue-on-error:` at any depth. */
function gatingKeys(text) {
  return code(text.split("\n")).filter((line) => /^\s*(- )?(if|continue-on-error):/.test(line));
}

/** The `run:` command of a step block, when it is a single-line command. */
function runCommand(step) {
  return /^\s*run: (.+?)\s*$/m.exec(step)?.[1];
}

/** Workflow files in this repository. */
function workflowFiles() {
  return readdirSync(workflowDir).filter((file) => /\.ya?ml$/.test(file)).sort();
}

/** True when the workflow's top-level `on:` block has a pull_request trigger. */
function triggersOnPullRequest(workflow) {
  return topLevelBlock(workflow, "on").some((line) => /^ {2}pull_request(?:_target)?:/.test(line));
}

/** Job display names (job `name:` else job id) of a workflow, in file order. */
function jobDisplayNames(workflow) {
  const names = [];
  let at = -1;
  for (const line of topLevelBlock(workflow, "jobs")) {
    const job = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (job) {
      names.push(job[1]);
      at = names.length - 1;
      continue;
    }
    const explicit = /^ {4}name:\s*(.+?)\s*$/.exec(line);
    if (explicit && at !== -1) names[at] = explicit[1];
  }
  return names;
}

/** Converts a shell glob made of literal text and `*` into an anchored RegExp. */
function globToRegExp(glob) {
  const escaped = glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
  return new RegExp(`^${escaped}$`);
}

describe("CODEOWNERS routes every path, and the guarded baseline paths explicitly, to the owner", () => {
  test("the file exists", () => {
    assert.equal(existsSync(codeownersPath), true);
  });

  test("every rule has a pattern and at least one owner, and the only owner is the repository owner", () => {
    const rules = parseCodeowners();
    assert.ok(rules.length > 0);
    for (const rule of rules) {
      assert.ok(rule.owners.length > 0, `rule "${rule.pattern}" has no owner`);
      assert.deepEqual(
        rule.owners.filter((candidate) => candidate !== owner),
        [],
        `rule "${rule.pattern}" names an owner other than ${owner}`,
      );
    }
  });

  test("the default rule for * exists once and is the first rule, because the last match wins", () => {
    const rules = parseCodeowners();
    assert.equal(rules.filter((rule) => rule.pattern === "*").length, 1);
    assert.equal(rules[0]?.pattern, "*");
  });

  test("the comment's ordering claim holds: the broader /scripts/ rule comes before the narrower /scripts/security/ rule", () => {
    const patterns = parseCodeowners().map((rule) => rule.pattern);
    assert.ok(patterns.indexOf("/scripts/") !== -1 && patterns.indexOf("/scripts/security/") !== -1);
    assert.ok(patterns.indexOf("/scripts/") < patterns.indexOf("/scripts/security/"));
  });

  test("the CODEOWNERS comment says it blocks a merge only when code-owner review is required in branch protection", () => {
    const comments = readFileSync(codeownersPath, "utf8")
      .split("\n")
      .filter((line) => line.startsWith("#"))
      .map((line) => line.replace(/^#\s?/, ""))
      .join(" ");
    assert.ok(
      comments.includes('It blocks a merge only when "Require review from Code Owners" is enabled in branch protection'),
    );
  });

  test("the file states the ordering rule it relies on (last match wins, default first)", () => {
    const text = readFileSync(codeownersPath, "utf8");
    assert.match(text, /The last matching pattern wins, so the\n# default comes first/);
    assert.match(text, /The security kit\n# below is narrower than \/scripts\/ and so comes after it\./);
  });

  for (const guarded of guardedPaths) {
    test(`guarded path ${guarded} has an explicit rule`, () => {
      assert.ok(parseCodeowners().map((rule) => rule.pattern).includes(guarded));
    });
  }

  test("every explicit rule names a path that exists in the repository", () => {
    const missing = parseCodeowners()
      .filter((rule) => rule.pattern !== "*")
      .filter((rule) => !existsSync(path.join(repoRoot, repoRelative(rule.pattern))))
      .map((rule) => rule.pattern);
    assert.deepEqual(missing, []);
  });
});

describe("pull request template carries the verdict gate", () => {
  /** Read per test, unconditionally, so a missing template fails with a clear ENOENT. */
  const readTemplate = () => readFileSync(templatePath, "utf8");
  const gate = () => section(readTemplate(), "Verdict gate");

  test("the file exists", () => {
    assert.equal(existsSync(templatePath), true);
  });

  for (const heading of ["## Summary", "## Verification", "## Changes manifest", "## Verdict gate"]) {
    test(`has the ${heading} section`, () => {
      assert.ok(readTemplate().includes(heading));
    });
  }

  for (const judge of judges) {
    test(`the stays-draft item of the Verdict gate names the ${judge} judge`, () => {
      const draftItem = bullet(gate(), /stays draft/i);
      assert.notEqual(draftItem, "");
      assert.match(draftItem, new RegExp(`(?<![\\w-])${judge}(?![\\w-])`, "i"));
    });
  }

  test("the stays-draft item says all five verdicts must cover the current head", () => {
    const draftItem = bullet(gate(), /stays draft/i);
    assert.match(draftItem, /all five/i);
    assert.match(draftItem, /current head/i);
  });

  test("the Verdict gate states that any new commit voids prior verdicts", () => {
    const voidItem = bullet(gate(), /new commit voids/i);
    assert.notEqual(voidItem, "");
    assert.match(voidItem, /prior verdicts/i);
  });

  test("the Verdict gate states a merge needs a registered verdict-marker approval from an authorized actor plus green required checks, never green CI alone", () => {
    const mergeItem = bullet(gate(), /^- \[ \] A merge needs/);
    assert.notEqual(mergeItem, "");
    assert.match(mergeItem, /registered verdict-marker approval from an authorized actor/i);
    assert.match(mergeItem, /green required checks/i);
    assert.match(mergeItem, /never green CI alone/i);
  });

  test("the Verdict gate says the marker registry is declared by the repository owner outside this repository", () => {
    assert.ok(
      gate().includes(
        "The registry of markers and authorized actors is declared by the repository owner outside this repository.",
      ),
    );
  });

  for (const label of fillInLabels) {
    test(`the Verdict gate has the fill-in label ${label}`, () => {
      assert.ok(gate().includes(label));
    });
  }

  for (const label of fillInLabels) {
    test(`the fill-in label ${label} is its own bullet-list line`, () => {
      assert.ok(gate().split("\n").some((line) => line.startsWith(`- ${label}`)));
    });
  }

  test("does not invent a marker syntax", () => {
    const template = readTemplate();
    assert.notEqual(template, "");
    assert.ok(!template.includes("<!--"));
  });
});

describe("README documents the repository controls without overstating them", () => {
  const readmeSection = () => section(readFileSync(readmePath, "utf8"), "Repository controls");

  test("has a Repository controls section", () => {
    assert.notEqual(readmeSection(), "");
  });

  for (const guarded of guardedPaths) {
    test(`lists the guarded path ${guarded}`, () => {
      assert.ok(readmeSection().includes(`\`${guarded.replace(/^\//, "")}\``));
    });
  }

  test("says CODEOWNERS blocks a merge only when branch protection enables code-owner review, a setting outside the repository's files", () => {
    const text = readmeSection();
    assert.ok(
      text.includes('It blocks a merge only when "Require review from Code Owners" is enabled in branch protection'),
    );
    assert.match(text, /a setting configured outside this repository's files/);
  });

  test("does not claim the baseline can only change by reviewed pull request", () => {
    assert.notEqual(readmeSection(), "");
    assert.doesNotMatch(readmeSection(), /(only changes?|changes? only) by (a )?reviewed (pull request|PR)/i);
  });

  test("does not claim branch protection enforces only the required status checks", () => {
    assert.notEqual(readmeSection(), "");
    assert.doesNotMatch(readmeSection(), /enforces only/i);
  });

  test("names the full path of this test file", () => {
    assert.ok(readmeSection().includes("tests/repo-controls.test.mjs"));
  });

  test("states the verdict gate is process policy: a merge needs a registered verdict-marker approval from an authorized actor, never green CI alone", () => {
    const text = readmeSection();
    assert.match(text, /verdict-marker approval from an authorized actor/i);
    assert.match(text, /never green CI alone/i);
    assert.match(text, /marker registry is declared by the repository owner, not by this repository/i);
  });

  for (const { check } of reportedChecks) {
    test(`names the reported check ${check}`, () => {
      assert.ok(readmeSection().includes(`\`${check}\``));
    });
  }

  test("pins the README's own gate wording: process policy, the five-judge stays-draft sentence, and prior verdicts voided", () => {
    const text = readmeSection();
    assert.match(text, /This is process policy:/);
    assert.ok(
      text.includes(
        "A PR stays draft until the code, test, doc, security, and changes-manifest judge verdicts all cover the current head.",
      ),
    );
    assert.ok(text.includes("Any new commit voids prior verdicts."));
    assert.ok(text.includes("The marker registry is declared by the repository owner, not by this repository."));
  });

  test("the README does not say which checks are required, and says so", () => {
    const text = readmeSection();
    assert.ok(text.includes("This list does not say which of them are required."));
    assert.equal((text.match(/technically enforced/g) ?? []).length, 1, "enforcement may be mentioned only in the settings sentence");
    assert.doesNotMatch(text, /\b(is|are) (a )?required checks?\b|\bis enforced\b|\bare enforced\b/i);
  });

  test("says the list covers only this repository's workflows and that some checks are skipped by design", () => {
    const text = readmeSection();
    assert.match(text, /covers only checks defined in this repository's workflows/);
    assert.match(text, /some are skipped by design \(draft pull requests, Dependabot or release-bot authors\)/);
    assert.match(text, /not every check runs on every pull request/);
  });

  test("says which checks are required, and whether a verdict approval is enforced, is configured in branch protection settings", () => {
    assert.ok(
      readmeSection().includes(
        "Which checks are required, and whether a verdict approval is technically enforced, is configured in the repository's branch protection settings, not by this repository's files.",
      ),
    );
  });
});

describe("reported checks match the checks the workflows actually define", () => {
  const derived = () =>
    workflowFiles()
      .filter((file) => triggersOnPullRequest(readWorkflowFile(file)))
      .flatMap((file) => jobDisplayNames(readWorkflowFile(file)).map((check) => ({ check, file })));
  const key = ({ check, file }) => `${file}:${check}`;

  test("the documented list equals the job names of every workflow that triggers on pull_request, no more and no fewer", () => {
    assert.deepEqual(derived().map(key).sort(), reportedChecks.map(key).sort());
  });

  for (const { check, file } of reportedChecks) {
    test(`${check} is a job id or job name in ${file}`, () => {
      assert.ok(jobDisplayNames(readWorkflowFile(file)).includes(check), `${file} has no job reporting "${check}"`);
    });
  }

  test("the README lists every derived check name and names the workflow file it comes from", () => {
    const readme = section(readFileSync(readmePath, "utf8"), "Repository controls");
    assert.ok(derived().length > 0);
    for (const { check, file } of derived()) {
      assert.ok(readme.includes(`\`${check}\``), `README does not list ${check}`);
      assert.ok(readme.includes(`.github/workflows/${file}`), `README does not name ${file}`);
    }
  });

  test("workflows that do not trigger on pull_request are not documented as reporting on pull requests", () => {
    const documentedFiles = new Set(reportedChecks.map(({ file }) => file));
    for (const file of workflowFiles()) {
      if (!triggersOnPullRequest(readWorkflowFile(file))) {
        assert.ok(!documentedFiles.has(file), `${file} does not trigger on pull_request`);
      }
    }
  });
});

describe("CI actually runs this test file", () => {
  const ciSteps = () => readWorkflowFile("ci.yml");
  const thisTest = "tests/repo-controls.test.mjs";

  /** The glob operand of the `node --test` command in ci.yml. */
  const nodeTestPattern = () => {
    const match = /^\s*run: node --test (\S+)\s*$/m.exec(ciSteps());
    assert.ok(match, "ci.yml has no `run: node --test <pattern>` step");
    return match[1];
  };

  test("this test file exists at the path the pattern is matched against", () => {
    assert.equal(existsSync(path.join(repoRoot, thisTest)), true);
  });

  test("the ci.yml `node --test` pattern covers tests/repo-controls.test.mjs", () => {
    assert.match(thisTest, globToRegExp(nodeTestPattern()));
  });

  test("the ci.yml lint step's node --check glob covers tests/repo-controls.test.mjs", () => {
    const match = /for f in (\S+); do node --check "\$f"; done/.exec(ciSteps());
    assert.ok(match, "ci.yml has no `for f in <glob>; do node --check` step");
    assert.match(thisTest, globToRegExp(match[1]));
  });

  test("the pattern does not match unrelated paths, so the assertion above can fail", () => {
    assert.doesNotMatch("tests/repo-controls.test.ts", globToRegExp(nodeTestPattern()));
    assert.doesNotMatch("scripts/repo-controls.test.mjs", globToRegExp(nodeTestPattern()));
  });
});

describe("the CI test command is exact and cannot be skipped or masked", () => {
  const exactNodeTest = /^node --test( tests\/\S+\.test\.mjs)+$/;
  const wired = [
    { file: "ci.yml", job: "test" },
    { file: "main-validation.yml", job: "validate" },
  ];
  const testStep = ({ file, job }) => {
    const steps = stepsOf(jobLinesOf(readWorkflowFile(file), job)).filter((step) =>
      /node --test/.test(step),
    );
    assert.equal(steps.length, 1, `${file} job ${job} must have exactly one node --test step`);
    return steps[0];
  };

  for (const target of wired) {
    test(`${target.file} job ${target.job}: the node --test command matches exactly, with no || true, ;, or &&`, () => {
      const command = runCommand(testStep(target));
      assert.ok(command, "node --test step has no single-line run command");
      assert.match(command, exactNodeTest);
      assert.doesNotMatch(command, /\|\||;|&&/);
    });

    test(`${target.file} job ${target.job}: the node --test step has no continue-on-error and no if`, () => {
      assert.deepEqual(gatingKeys(testStep(target)), []);
    });
  }

  test("ci.yml: the test job has no continue-on-error and no if at job level or on any of its steps", () => {
    assert.ok(jobLinesOf(readWorkflowFile("ci.yml"), "test").length > 0);
    assert.deepEqual(gatingKeys(jobLinesOf(readWorkflowFile("ci.yml"), "test").join("\n")), []);
  });

  test("main-validation.yml: the validate job has no continue-on-error (its pre-existing release-skip if is not asserted here)", () => {
    const lines = jobLinesOf(readWorkflowFile("main-validation.yml"), "validate");
    assert.ok(lines.length > 0);
    assert.deepEqual(
      gatingKeys(lines.join("\n")).filter((line) => /continue-on-error:/.test(line)),
      [],
    );
  });
});

describe("this test file keeps one implementation of each helper", () => {
  test("exactly one helper splits a job into steps", () => {
    const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
    assert.equal((source.match(/split\(\/\^ \{6\}- \/m\)/g) ?? []).length, 1);
  });
});

describe("actionlint workflow reports on every pull request and runs a pinned, verified tool", () => {
  const readWorkflow = () => readWorkflowFile("actionlint.yml");
  const actionlintSteps = () => stepsOf(jobLinesOf(readWorkflow(), "actionlint"));

  test("the file exists and is named actionlint", () => {
    assert.equal(existsSync(workflowPath), true);
    assert.match(readWorkflow(), /^name: actionlint\s*$/m);
  });

  test("pull_request is bare: no paths, branches, or types filter, so the check always reports", () => {
    const onBlock = topLevelBlock(readWorkflow(), "on");
    const at = onBlock.findIndex((line) => /^ {2}pull_request:\s*$/.test(line));
    assert.notEqual(at, -1, "pull_request trigger missing or not bare");
    const next = code(onBlock.slice(at + 1))[0] ?? "";
    assert.match(next, /^ {2}[a-z_]+:/, "pull_request must be followed by a sibling trigger, not a filter");
  });

  test("also runs on push to main and on workflow_dispatch", () => {
    const onText = topLevelBlock(readWorkflow(), "on").join("\n");
    assert.match(onText, /^ {2}push:\s*\n {4}branches: \[main\]\s*$/m);
    assert.match(onText, /^ {2}workflow_dispatch: \{\}\s*$/m);
  });

  test("never uses pull_request_target or workflow_run", () => {
    assert.doesNotMatch(readWorkflow(), /pull_request_target/);
    assert.doesNotMatch(readWorkflow(), /workflow_run/);
  });

  test("permissions are exactly contents: read, declared once at the top level", () => {
    const workflow = readWorkflow();
    assert.equal((workflow.match(/^\s*permissions:/gm) ?? []).length, 1);
    assert.deepEqual(
      code(topLevelBlock(workflow, "permissions")).map((line) => line.trim()),
      ["contents: read"],
    );
  });

  test("the actionlint job body has no job-level permissions key", () => {
    const jobLines = topLevelBlock(readWorkflow(), "jobs");
    assert.equal(jobLines.filter((line) => /^ {4}permissions:/.test(line)).length, 0);
  });

  test("neither the job nor any step has continue-on-error or if", () => {
    const lines = jobLinesOf(readWorkflow(), "actionlint");
    assert.ok(lines.length > 0);
    assert.ok(actionlintSteps().length >= 3, "expected checkout, install, and run steps");
    assert.deepEqual(gatingKeys(lines.join("\n")), []);
    assert.deepEqual(gatingKeys(readWorkflow()), []);
  });

  test("has exactly one job with id actionlint, with no name and no if", () => {
    const jobLines = topLevelBlock(readWorkflow(), "jobs");
    const ids = jobLines.map((line) => /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line)?.[1]).filter(Boolean);
    assert.deepEqual(ids, ["actionlint"]);
    assert.equal(jobLines.filter((line) => /^ {4}(name|if):/.test(line)).length, 0);
  });

  test("runs on a GitHub-hosted ubuntu-latest runner", () => {
    const jobLines = topLevelBlock(readWorkflow(), "jobs");
    assert.ok(jobLines.some((line) => /^ {4}runs-on: ubuntu-latest\s*$/.test(line)));
  });

  test("every uses: is pinned to a 40-hex commit SHA", () => {
    const uses = readWorkflow()
      .split("\n")
      .filter((line) => /\buses:/.test(line) && !line.trim().startsWith("#"));
    assert.ok(uses.length > 0);
    for (const line of uses) {
      assert.match(line, /uses:\s*[\w./-]+@[0-9a-f]{40}(\s|$)/, `unpinned action: ${line.trim()}`);
    }
  });

  test("checkout does not persist credentials", () => {
    const checkout = actionlintSteps().find((step) => /uses: actions\/checkout@/.test(step));
    assert.ok(checkout, "checkout step missing");
    assert.match(checkout, /persist-credentials: false/);
  });

  test("the install step uses shell: bash with set -euo pipefail and pins version and digest in env", () => {
    const install = actionlintSteps().find((step) => /ACTIONLINT_SHA256/.test(step));
    assert.ok(install, "install step missing");
    assert.match(install, /shell: bash/);
    assert.match(install, /set -euo pipefail/);
    assert.match(install, /ACTIONLINT_VERSION: 1\.7\.12\s*$/m);
    assert.match(install, new RegExp(`ACTIONLINT_SHA256: ${actionlintSha256}\\s*$`, "m"));
  });

  test("the install step verifies the digest with exactly one unchained sha256sum line, before extracting", () => {
    const install = actionlintSteps().find((step) => /ACTIONLINT_SHA256/.test(step));
    assert.ok(install, "install step missing");
    const lines = install.split("\n").map((line) => line.trim());
    const verifyAt = lines.indexOf(verifyLine);
    assert.notEqual(verifyAt, -1, "exact verification line missing");
    assert.equal(lines.filter((line) => line.includes("sha256sum")).length, 1);
    const tarAt = lines.findIndex((line) => line.startsWith("tar "));
    assert.notEqual(tarAt, -1, "extraction line missing");
    assert.ok(verifyAt < tarAt, "digest must be verified before extraction");
    assert.doesNotMatch(install, /\|\|\s*true/);
  });

  test("the install step downloads from the actionlint releases and does not rely on a checksums file", () => {
    const install = actionlintSteps().find((step) => /ACTIONLINT_SHA256/.test(step));
    assert.ok(install, "install step missing");
    assert.match(install, /https:\/\/github\.com\/rhysd\/actionlint\/releases\/download\//);
    assert.doesNotMatch(install, /checksums/i);
  });

  test("the last step runs ./actionlint -color with shell: bash", () => {
    const steps = actionlintSteps();
    const last = steps[steps.length - 1] ?? "";
    assert.match(last, /shell: bash/);
    assert.match(last, /run: \.\/actionlint -color\s*$/);
  });
});

describe("the verdict gate's required-checks input mirrors the emitted checks minus the documented exclusions plus the CodeQL default-setup Analyze (...) contexts", () => {
  test("the gate requires exactly the emitted checks minus the documented exclusions plus the CodeQL default-setup Analyze (...) contexts", () => {
    const text = readWorkflowFile("verdict-gate.yml");
    const match = /^ *required-checks: "([^"]+)"/m.exec(text);
    assert.ok(match, "verdict-gate.yml carries a quoted required-checks input");
    const gate = match[1].split(",").map((name) => name.trim()).filter((name) => name !== "");
    const emitted = new Set(
      workflowFiles()
        .filter((file) => triggersOnPullRequest(readWorkflowFile(file)))
        .flatMap((file) => jobDisplayNames(readWorkflowFile(file))),
    );
    // The gate cannot attest itself (its own run is in flight while it runs);
    // version-immutability is skipped by design for release-bot PRs; the
    // automerge enablement checks are not branch-protection required; the
    // release emission (AzDO #3249) acts only on a closed+merged Dependabot
    // pull request, so it is skipped on every open pull request - and the
    // gate refuses every conclusion but success, so a skipped conclusion
    // must never be required. The Analyze (...) contexts are platform-emitted,
    // not emitted by any workflow file, and are declared in the
    // codeqlRequiredChecks constant.
    const exclusions = new Set(["version-immutability", "enable-automerge", "dependabot-auto-merge", "verdict-gate", "emit-release-dispatch"]);
    // CodeQL default setup emits these check runs from the platform's
    // configuration, not from a workflow file; main's branch protection
    // requires them, so the gate's verdict must attest them too. The CodeQL
    // summary check stays out: it concludes neutral on some release-bot pull
    // requests, and the gate action refuses every conclusion but success.
    const codeqlRequiredChecks = ["Analyze (actions)", "Analyze (javascript-typescript)", "Analyze (python)"];
    const expected = [...[...emitted].filter((name) => !exclusions.has(name)), ...codeqlRequiredChecks].sort();
    assert.deepEqual([...gate].sort(), expected);
  });

  test("the gate does not list the contexts it cannot attest by construction (itself, version-immutability, CodeQL)", () => {
    const text = readWorkflowFile("verdict-gate.yml");
    const match = /^ *required-checks: "([^"]+)"/m.exec(text);
    assert.ok(match, "verdict-gate.yml carries a quoted required-checks input");
    const gate = match[1].split(",").map((name) => name.trim()).filter((name) => name !== "");
    for (const name of ["verdict-gate", "version-immutability", "CodeQL"]) {
      assert.ok(!gate.includes(name), `the gate must not list ${name}`);
    }
  });

  test("the gate never skips: sole pull_request trigger with the labeled type, no issue_comment re-run, no job-level if", () => {
    const text = readWorkflowFile("verdict-gate.yml");
    assert.match(text, /^ {2}pull_request:\n {4}types: \[opened, synchronize, reopened, labeled\]$/m, "the sole pull_request trigger with the labeled green-flip type is missing");
    assert.doesNotMatch(text, /^ {2}issue_comment:/m, "the privileged issue_comment re-run is retired by the trigger redesign");
    assert.doesNotMatch(text, /^ {4}if:/m, "the gate never skips: a job-level if would report Success while skipped");
  });
});

describe("every workflow action is pinned to a commit SHA (AzDO #3114)", () => {
  const PINNED_USES = /^\s*(?:- )?uses:\s*[\w./-]+@[0-9a-f]{40}\s+#\s+\S/;
  const USES_KEY = /(?:^|[{,\s])["']?uses["']?\s*:/;
  const TAG_REF = /[\w.-]+\/[\w./-]+@(?:v\d[\w.-]*|main|master)\b/;

  test("every uses: in every .yml and .yaml workflow is a block-style <action>@<40-hex sha> followed by a trailing comment, and no tag-form action reference remains", () => {
    const offenders = [];
    let examined = 0;
    for (const file of workflowFiles()) {
      readWorkflowFile(file).split("\n").forEach((line, index) => {
        if (line.trimStart().startsWith("#")) return;
        const code = line.replace(/\s+#.*$/, "");
        if (USES_KEY.test(code)) {
          examined += 1;
          if (!PINNED_USES.test(line)) offenders.push(`${file}:${index + 1}: ${line.trim()}`);
        }
        if (TAG_REF.test(code)) offenders.push(`${file}:${index + 1}: tag-form action reference: ${line.trim()}`);
      });
    }
    assert.ok(examined > 0, "no uses: lines found under .github/workflows");
    assert.deepEqual(offenders, []);
  });
});
