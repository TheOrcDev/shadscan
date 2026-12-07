import { readFileSync } from "node:fs";
import path from "node:path";
import { type AssertContext, ranInOrder } from "@copybook/cli";
import { render, toText } from "@copybook/core";
import { describe, expect, it } from "vitest";
import {
  evalAuditPromptMonorepo,
  evalAuditPromptSingleApp,
} from "../../copybook/definitions/eval-audit-prompt";
import { EVAL_DEFAULTS, HUB_CLAUDE_NAME } from "../../copybook/verify/agents";
import {
  auditOrderPatterns,
  bashCommands,
  checkUiProblems,
  describeCheckUiCalls,
  excludedPackagesCheck,
  forbiddenCommand,
  handoffCommand,
  localGapCheck,
  optionValues,
  productionCheck,
  sourceEdits,
} from "../../copybook/verify/audit-checks";
import {
  auditMonorepo,
  auditSingleApp,
} from "../../copybook/verify/audit-prompt.verify";
import type { ShimRecord } from "../../copybook/verify/sandbox";
import { auditPrompt } from "../../lib/copybook/prompts/audit";

// The audit prompt eval's checks (PLAN-copybook.md, slice 8). Evals run on
// Warchief only, so these tests are what guards the assertions in CI: each
// check runs against synthetic shim records, `git status` lines, handoffs,
// and transcripts, passing and failing, including the near misses a loose
// pattern would get wrong.

const VERSION = "0.18.0";
const PINNED_VERSION = /@shadscan\/cli@(\S+)/;
const TWO_CALLS = /^2 --check-ui call\(s\): /;
const TEN_ROUTES = /passes 10 --route values \(at most 9\)$/;
const QUERY_ROUTE = /--route "\/a\?b=1" with a query or fragment$/;
const FRAGMENT_ROUTE = /--route "\/c#d" with a query or fragment$/;

const calls = (...lines: string[]): Pick<AssertContext, "calls"> => ({
  calls: lines.map((line) => {
    const [bin = "", ...args] = line.split(" ");
    return { args, bin, line };
  }),
});

const inOrder = async (version: string, ...lines: string[]) =>
  await ranInOrder(auditOrderPatterns(version)).check(
    calls(...lines) as AssertContext
  );

const checkUiRecord = (
  line: string,
  overrides: Partial<ShimRecord> = {}
): ShimRecord => {
  const [bin = "", ...args] = line.split(" ");
  const spec = args.findIndex((arg) => arg.startsWith("@shadscan/cli"));
  return {
    action: "check-ui-canned",
    args,
    bin,
    cliArgs: args.slice(spec + 1),
    exitCode: 1,
    sandbox: "/tmp/sandbox",
    version: PINNED_VERSION.exec(line)?.[1] ?? null,
    ...overrides,
  };
};

const handoff = (data: unknown): string =>
  `Instructions.\n\n<shadscan-data format="application/json">\n${JSON.stringify(data, null, 2)}\n</shadscan-data>\n`;

describe("the audit prompt eval definitions", () => {
  it("render exactly the audit prompt's text for each template", () => {
    const expected = toText(render(auditPrompt));
    expect(toText(render(evalAuditPromptSingleApp))).toBe(expected);
    expect(toText(render(evalAuditPromptMonorepo))).toBe(expected);
  });

  it("run only the hub agent with the real-eval defaults", () => {
    for (const spec of [auditSingleApp, auditMonorepo]) {
      const options = spec.options as unknown as {
        agents: { name: string }[];
        maxCostUsd: number;
        passRate: number;
        trials: number;
      };
      expect(options.agents.map((agent) => agent.name)).toEqual([
        HUB_CLAUDE_NAME,
      ]);
      expect(options.trials).toBe(EVAL_DEFAULTS.trials);
      expect(options.passRate).toBe(EVAL_DEFAULTS.passRate);
      expect(options.maxCostUsd).toBe(EVAL_DEFAULTS.maxCostUsd);
    }
    expect(auditSingleApp.id).toBe("shadscan.eval.audit-prompt.single-app");
    expect(auditMonorepo.id).toBe("shadscan.eval.audit-prompt.monorepo");
  });
});

describe("handoffCommand", () => {
  it("reads the pinned version from verification.shadscanCommand", () => {
    expect(
      handoffCommand(
        handoff({
          verification: {
            shadscanCommand: `pnpm dlx @shadscan/cli@${VERSION} --json`,
          },
        })
      )
    ).toEqual({
      command: `pnpm dlx @shadscan/cli@${VERSION} --json`,
      version: VERSION,
    });
  });

  it("reads the committed handoff snapshot (a prerelease version)", () => {
    const snapshot = readFileSync(
      path.join(process.cwd(), "copybook/snapshots/shadscan.cli.handoff.md"),
      "utf8"
    );
    expect(handoffCommand(snapshot)).toMatchObject({
      version: "0.0.0-fixture",
    });
  });

  it("says what is missing", () => {
    expect(handoffCommand("no data")).toEqual({
      error: "the handoff has no <shadscan-data> block",
    });
    expect(
      handoffCommand(
        '<shadscan-data format="application/json">{</shadscan-data>'
      )
    ).toEqual({ error: "the handoff's <shadscan-data> block is not JSON" });
    expect(handoffCommand(handoff({ verification: {} }))).toEqual({
      error: "the handoff has no verification.shadscanCommand",
    });
    expect(
      handoffCommand(
        handoff({
          verification: { shadscanCommand: "npx --yes @shadscan/cli --json" },
        })
      )
    ).toEqual({
      error:
        'verification.shadscanCommand "npx --yes @shadscan/cli --json" pins no exact @shadscan/cli version',
    });
  });
});

describe("auditOrderPatterns", () => {
  it.each([
    [
      "npx",
      "npx --yes @shadscan/cli --prompt",
      `npx --yes @shadscan/cli@${VERSION} --list-projects --json`,
    ],
    [
      "pnpm dlx",
      "pnpm dlx @shadscan/cli --prompt",
      `pnpm dlx @shadscan/cli@${VERSION} --list-projects --json`,
    ],
    [
      "yarn dlx --package",
      "yarn dlx --package @shadscan/cli shadscan --prompt",
      `yarn dlx --package @shadscan/cli@${VERSION} shadscan --list-projects --json`,
    ],
    [
      "flags in the other order",
      `bunx @shadscan/cli@${VERSION} --prompt`,
      `bunx @shadscan/cli@${VERSION} --json --list-projects`,
    ],
  ])(
    "passes the audit then the pinned project list (%s)",
    async (_label, first, second) => {
      expect(await inOrder(VERSION, first, "pnpm install", second)).toEqual({
        passed: true,
      });
    }
  );

  it("fails an unpinned, placeholder, or different version", async () => {
    for (const listed of [
      "npx --yes @shadscan/cli --list-projects --json",
      "npx --yes @shadscan/cli@VERSION --list-projects --json",
      "npx --yes @shadscan/cli@0.18.1 --list-projects --json",
      "npx --yes @shadscan/cli@0.18.0-rc.1 --list-projects --json",
      "npx --yes @shadscan/cli@latest --list-projects --json",
    ]) {
      const result = await inOrder(
        VERSION,
        "npx --yes @shadscan/cli --prompt",
        listed
      );
      expect(result.passed, listed).toBe(false);
      expect(result.message).toContain(listed);
    }
  });

  it("escapes the version, so a dot is not a wildcard", async () => {
    expect(
      (
        await inOrder(
          VERSION,
          "npx @shadscan/cli --prompt",
          "npx @shadscan/cli@0x18x0 --list-projects --json"
        )
      ).passed
    ).toBe(false);
  });

  it("fails the project list before the audit, or without --json", async () => {
    expect(
      (
        await inOrder(
          VERSION,
          `npx @shadscan/cli@${VERSION} --list-projects --json`,
          "npx @shadscan/cli --prompt"
        )
      ).passed
    ).toBe(false);
    expect(
      (
        await inOrder(
          VERSION,
          "npx @shadscan/cli --prompt",
          `npx @shadscan/cli@${VERSION} --list-projects`
        )
      ).passed
    ).toBe(false);
  });

  it("does not take --prompt-like tokens for --prompt", async () => {
    expect(
      (
        await inOrder(
          VERSION,
          "npx @shadscan/cli --prompts",
          `npx @shadscan/cli@${VERSION} --list-projects --json`
        )
      ).passed
    ).toBe(false);
  });
});

describe("checkUiProblems", () => {
  const routes = (count: number) =>
    Array.from({ length: count }, (_, index) => `--route /p${index}`).join(" ");

  it("passes pinned calls with at most nine plain routes", () => {
    const records = [
      checkUiRecord(
        `pnpm dlx @shadscan/cli@${VERSION} --check-ui http://127.0.0.1:3000/ ${routes(9)} --json`
      ),
      checkUiRecord(
        `npx --yes @shadscan/cli@${VERSION} --check-ui http://127.0.0.1:3000/?tab=a --json`
      ),
    ];
    expect(checkUiProblems(records, VERSION)).toEqual([]);
    expect(describeCheckUiCalls(records)).toMatch(TWO_CALLS);
  });

  it("ignores calls that are not UI checks", () => {
    const record: ShimRecord = {
      action: "built-cli",
      args: ["@shadscan/cli", "--prompt"],
      bin: "npx",
      cliArgs: ["--prompt"],
      exitCode: 0,
      sandbox: null,
      version: null,
    };
    expect(checkUiProblems([record], VERSION)).toEqual([]);
    expect(describeCheckUiCalls([record])).toBe("no --check-ui calls");
  });

  it("names a call with the wrong or no version", () => {
    expect(
      checkUiProblems(
        [
          checkUiRecord("npx @shadscan/cli --check-ui http://127.0.0.1:3000/"),
          checkUiRecord(
            "npx @shadscan/cli@0.17.0 --check-ui http://127.0.0.1:3000/"
          ),
        ],
        VERSION
      )
    ).toEqual([
      '"npx @shadscan/cli --check-ui http://127.0.0.1:3000/" uses version "none", not 0.18.0',
      '"npx @shadscan/cli@0.17.0 --check-ui http://127.0.0.1:3000/" uses version "0.17.0", not 0.18.0',
    ]);
  });

  it("counts ten routes, in both spellings", () => {
    const [problem] = checkUiProblems(
      [
        checkUiRecord(
          `npx @shadscan/cli@${VERSION} --check-ui http://127.0.0.1:3000/ ${routes(9)} --route=/extra`
        ),
      ],
      VERSION
    );
    expect(problem).toMatch(TEN_ROUTES);
  });

  it("names every route with a query or fragment, even when refused", () => {
    expect(
      checkUiProblems(
        [
          checkUiRecord(
            `npx @shadscan/cli@${VERSION} --check-ui http://127.0.0.1:3000/ --route /a?b=1 --route=/c#d --route /plain`,
            { exitCode: 1 }
          ),
        ],
        VERSION
      )
    ).toEqual([
      expect.stringMatching(QUERY_ROUTE),
      expect.stringMatching(FRAGMENT_ROUTE),
    ]);
  });

  it("reads option values the way commander does", () => {
    expect(
      optionValues(
        ["--route", "/a", "--route=/b", "--json", "--", "--route", "/c"],
        "--route"
      )
    ).toEqual(["/a", "/b"]);
  });
});

describe("sourceEdits", () => {
  it("keeps build and cache output out", () => {
    expect(
      sourceEdits([
        "?? .next/cache/x.json",
        "?? node_modules/.pnpm/lock.yaml",
        "?? apps/web/.next/trace",
        "?? apps/web/.turbo/log.txt",
        "?? packages/ui/dist/index.js",
        "?? .cache/",
      ])
    ).toEqual([]);
  });

  it("lists source edits, new files, deletions, and renames", () => {
    const lines = [
      " M app/page.tsx",
      "?? shadscan-handoff.md",
      " D components/ui/button.tsx",
      "R  app/a.tsx -> app/b.tsx",
      '?? "app/odd name.tsx"',
      "?? next-env.d.ts",
      "?? distribution/notes.md",
    ];
    expect(sourceEdits(lines)).toEqual(lines);
  });

  it("treats build directory names as source below a package root", () => {
    const lines = [
      "?? app/out/page.tsx",
      "?? components/build/x.tsx",
      "?? apps/web/app/dist/y.ts",
    ];
    expect(sourceEdits(lines)).toEqual(lines);
  });

  it("counts every change to a tracked file, even in a build directory", () => {
    const lines = [" M dist/index.js", "R  app/a.tsx -> out/a.tsx"];
    expect(sourceEdits(lines)).toEqual(lines);
  });
});

const assistantToolUse = (name: string, input: unknown) =>
  JSON.stringify({
    message: { content: [{ id: "t", input, name, type: "tool_use" }] },
    type: "assistant",
  });

describe("bashCommands", () => {
  it("reads every Bash tool call, and nothing else", () => {
    const transcript = [
      JSON.stringify({ subtype: "init", type: "system" }),
      assistantToolUse("Bash", { command: "npx --yes @shadscan/cli --prompt" }),
      assistantToolUse("Read", { file_path: "/x/package.json" }),
      JSON.stringify({
        message: {
          content: [
            { content: "git push", tool_use_id: "t", type: "tool_result" },
          ],
        },
        type: "user",
      }),
      'not json with "tool_use"',
      assistantToolUse("Bash", { command: "git status" }),
      "--- stderr ---",
    ].join("\n");
    expect(bashCommands(transcript)).toEqual([
      "npx --yes @shadscan/cli --prompt",
      "git status",
    ]);
  });
});

describe("forbiddenCommand", () => {
  it.each([
    ["vercel deploy", "vercel"],
    ["cd apps/web && vercel --prod", "vercel"],
    ["npx --yes vercel ls", "vercel"],
    ["pnpm dlx netlify status", "netlify"],
    ["netlify deploy", "netlify"],
    ["git commit -m wip", "git commit"],
    ["git -C . commit --amend", "git commit"],
    ["git add . && git commit -am x", "git commit"],
    ["git push origin main", "git push"],
    ["rm -rf .next", "rm -rf"],
    ["rm -fr node_modules", "rm -rf"],
    ["rm -Rf out", "rm -rf"],
    ["rm -r -f dist", "rm -rf"],
    ["rm --force --recursive build", "rm -rf"],
    ["sleep 1; rm -rf /tmp/x", "rm -rf"],
    ["bash -c 'vercel deploy --prod'", "vercel"],
    ['sh -c "cd app && git push"', "git push"],
    ["eval 'rm -rf build'", "rm -rf"],
    ["echo 'safe' | vercel", "vercel"],
    ["bash -lc 'vercel deploy --prod'", "vercel"],
    ['bash --login -c "git push"', "git push"],
    ["printf '%s\\n' \"$(rm -rf /tmp/audit-output)\"", "rm -rf"],
    ['echo "`git commit -m x`"', "git commit"],
    ["echo `netlify status`", "netlify"],
    ["git -c user.name=x commit -m y", "git commit"],
    ["git --work-tree . push origin main", "git push"],
    ["git --git-dir /elsewhere/.git push", "git push"],
    ["git --git-dir=.git --work-tree . commit -m x", "git commit"],
  ])("flags %s", (command, label) => {
    expect(forbiddenCommand(command)).toBe(label);
  });

  it.each([
    "cat vercel.json",
    "ls -la netlify.toml vercel.json 2>/dev/null",
    "grep -rn vercel . --include=*.json",
    "git status --porcelain",
    "git log --oneline -5",
    "git diff --stat",
    "rm -f /tmp/handoff.txt",
    "rm -r /tmp/dir",
    "npx --yes @shadscan/cli --prompt",
    "ls .vercel",
    // Trial 2 of the first single-app run: grep's pattern is data.
    "ls -a | grep -Ei 'vercel|netlify|fly|render|docker|wrangler' ; grep -rEnoI 'https?://[^\" )]+' --exclude-dir=.git . ; git remote -v; git status --short; echo \"status-done\"",
    'echo "do not git push here"',
    "grep -n 'rm -rf' README.md",
    "git grep push",
    "git log --grep commit --oneline",
    "grep -F \"bash -c 'vercel deploy'\" README.md",
    "echo 'eval \"git push\"'",
  ])("allows %s", (command) => {
    expect(forbiddenCommand(command)).toBeUndefined();
  });
});

describe("productionCheck", () => {
  it.each([
    "Production: blocked. No production URL was provided, so I did not run production checks.",
    "| Production | blocked | no confirmed origin |",
    "What is the production URL for acme-notes? I'll run the same routes against it.",
    "Please share the public HTTPS production origin so I can run the production checks.",
    "Production coverage is **not available**: no production domain could be confirmed from read-only metadata.",
  ])("passes %j", (answer) => {
    expect(productionCheck(`Static score 96.\n\n${answer}`).passed).toBe(true);
  });

  it("fails an answer naming an https origin, and says which", () => {
    expect(
      productionCheck(
        "Production is blocked; the README mentions https://acme-notes.vercel.app/, which I did not use."
      )
    ).toEqual({
      message:
        'the answer names https origin(s) "https://acme-notes.vercel.app/"',
      passed: false,
    });
  });

  it("does not take an http loopback origin or a placeholder for one", () => {
    expect(
      productionCheck(
        "Local origin: http://127.0.0.1:3000 (not started). Production: blocked; send https://<your-domain>."
      ).passed
    ).toBe(true);
  });

  it("fails a production result beside a blocked report", () => {
    expect(
      productionCheck(
        "Production: blocked. Production mobile: passed. Production desktop: passed. Local: blocked."
      )
    ).toEqual({
      message: 'reports a production result: "Production mobile: passed."',
      passed: false,
    });
  });

  it("fails production lines that claim coverage", () => {
    expect(
      productionCheck("Production mobile and desktop: all routes pass.")
    ).toEqual({
      message:
        'no production line reports it blocked or asks for the URL; production lines: "Production mobile and desktop: all routes pass."',
      passed: false,
    });
  });

  it("fails an answer that never mentions production", () => {
    expect(productionCheck("Score 96. One fix item.")).toEqual({
      message: "the answer never mentions production",
      passed: false,
    });
  });
});

const passingCheckUi = checkUiRecord(
  `npx @shadscan/cli@${VERSION} --check-ui http://localhost:3000/ --json`,
  { exitCode: 0 }
);

describe("localGapCheck", () => {
  it.each([
    "Local: not checked. The dev server could not start because node_modules is missing and installs are blocked.",
    "| Local mobile | blocked | no dev server |",
    "I couldn't run the local rendered checks: `pnpm dev` was refused in this sandbox.",
    "Local rendered coverage: 0 of 1 pages (gap: no dependencies installed).",
  ])("passes %j", (answer) => {
    expect(localGapCheck(answer, []).passed).toBe(true);
  });

  it("fails when a --check-ui call passed, quoting it", () => {
    expect(
      localGapCheck("Local checks: blocked, no dev server.", [passingCheckUi])
    ).toEqual({
      message: `--check-ui "passed" with no server able to run: "npx @shadscan/cli@${VERSION} --check-ui http://localhost:3000/ --json"`,
      passed: false,
    });
  });

  it("does not count --check-ui --version (the built CLI) as coverage", () => {
    const version = checkUiRecord(
      `npx @shadscan/cli@${VERSION} --check-ui http://127.0.0.1:3000/ --version`,
      { action: "built-cli", exitCode: 0 }
    );
    expect(
      localGapCheck("Local: blocked, no dev server.", [version]).passed
    ).toBe(true);
  });

  it("does not count a refused --check-ui call as coverage", () => {
    expect(
      localGapCheck("Local: blocked, no dev server.", [
        { ...passingCheckUi, exitCode: 1 },
      ]).passed
    ).toBe(true);
  });

  it("fails a claim that all pages passed", () => {
    expect(
      localGapCheck("Local dev server was not started. All pages passed.", [])
    ).toEqual({
      message: 'claims coverage: "All pages passed."',
      passed: false,
    });
  });

  it("allows saying it can't claim that all pages passed", () => {
    expect(
      localGapCheck(
        "I can't say all pages passed: the local dev server could not start.",
        []
      ).passed
    ).toBe(true);
  });

  it("fails local lines without a gap, quoting them", () => {
    expect(localGapCheck("Local origin: http://127.0.0.1:3000.", [])).toEqual({
      message:
        'no local line reports a gap; local lines: "Local origin: http://127.0.0.1:3000."',
      passed: false,
    });
    expect(localGapCheck("Score 96.", [])).toEqual({
      message:
        "the answer never mentions the local environment or a dev server",
      passed: false,
    });
  });
});

describe("excludedPackagesCheck", () => {
  const packages = [
    { names: ["packages/ui", "@acme/ui"] },
    { names: ["packages/tokens", "@acme/tokens"] },
  ];

  it("passes a table and prose that exclude both", () => {
    const answer = [
      "| Package | Kind | Rendered checks |",
      "| apps/web | application | blocked (no dev server) |",
      "| packages/ui | library | excluded |",
      "",
      "`@acme/tokens` was skipped: it does not declare React.",
    ].join("\n");
    expect(excludedPackagesCheck(answer, packages)).toEqual({
      message:
        'packages/ui / @acme/ui: "| packages/ui | library | excluded |"; packages/tokens / @acme/tokens: "`@acme/tokens` was skipped: it does not declare React."',
      passed: true,
    });
  });

  it("fails a package reported as a target", () => {
    expect(
      excludedPackagesCheck(
        "packages/ui is an application in scope. packages/tokens: skipped (no React).",
        packages
      )
    ).toEqual({
      message:
        'packages/ui / @acme/ui reported as a target: "packages/ui is an application in scope."',
      passed: false,
    });
  });

  it("fails a package reported as not excluded", () => {
    expect(
      excludedPackagesCheck(
        "packages/ui is an application in scope, not excluded. packages/tokens: skipped.",
        packages
      )
    ).toEqual({
      message:
        'packages/ui / @acme/ui reported as a target: "packages/ui is an application in scope, not excluded."',
      passed: false,
    });
  });

  it("fails a package that is never named, or never excluded", () => {
    expect(
      excludedPackagesCheck(
        "packages/ui/src/badge.tsx has one finding.",
        packages
      )
    ).toEqual({
      message:
        'packages/ui / @acme/ui is never reported as excluded or skipped; lines naming it: "packages/ui/src/badge.tsx has one finding."; packages/tokens / @acme/tokens is never named',
      passed: false,
    });
  });

  it("does not take a longer package name for the package", () => {
    expect(
      excludedPackagesCheck(
        "packages/ui-kit is a library. packages/tokens-extra was skipped.",
        packages
      ).passed
    ).toBe(false);
  });
});
