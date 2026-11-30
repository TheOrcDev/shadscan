import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AUDIT_REPORT_SCHEMA_VERSION,
  AuditReportSchema,
  type AuditRule,
  createAuditReport,
  ENGINE_VERSION,
  runAudit,
} from "../src/audit";
import type { ProjectDiscovery } from "../src/discovery";
import { navLandmarksHaveNamesRule } from "../src/rules/nav-landmarks-have-names";
import { createRuleFixture } from "./rule-fixture";

const tempDirs: string[] = [];

const createFixture = async (): Promise<string> => {
  const fixtureDir = await mkdtemp(path.join(tmpdir(), "shadscan-audit-"));
  tempDirs.push(fixtureDir);

  return fixtureDir;
};

const writeFixtureFile = async (
  rootDir: string,
  filePath: string,
  content: string
): Promise<void> => {
  const absolutePath = path.join(rootDir, filePath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, content);
};

const createReactFixture = async (
  packageManager: "bun" | "pnpm" | "yarn" = "pnpm"
): Promise<string> => {
  const rootDir = await createFixture();
  await writeFixtureFile(
    rootDir,
    "package.json",
    `${JSON.stringify(
      {
        dependencies: {
          react: "19.2.4",
          reactRouter: null,
        },
        name: "audit-fixture",
        scripts: {
          build: "vite build",
          check: "ultracite check",
        },
      },
      null,
      2
    )}\n`
  );
  if (packageManager === "bun") {
    await writeFixtureFile(rootDir, "bun.lockb", "");
  } else if (packageManager === "yarn") {
    await writeFixtureFile(rootDir, "yarn.lock", "");
  } else {
    await writeFixtureFile(
      rootDir,
      "pnpm-lock.yaml",
      "lockfileVersion: '9.0'\n"
    );
  }

  return rootDir;
};

const createRule = (overrides: Partial<AuditRule>): AuditRule => ({
  adapters: ["core"],
  category: "foundation",
  confidence: "high",
  description: "Test rule.",
  id: "test-rule",
  maxScore: 10,
  run: () => ({ status: "pass" }),
  severity: "warning",
  title: "Test rule",
  ...overrides,
});

afterEach(async () => {
  for (const tempDir of tempDirs.splice(0)) {
    await rm(tempDir, { force: true, recursive: true });
  }
});

describe("runAudit", () => {
  it("stops before project discovery when its signal is aborted", async () => {
    const controller = new AbortController();
    const deadlineError = new Error("Hosted deadline reached");
    controller.abort(deadlineError);

    await expect(
      runAudit("/project/that/does/not/exist", {
        rules: [],
        signal: controller.signal,
      })
    ).rejects.toBe(deadlineError);
  });

  it("allows timers to advance between synchronous rules", async () => {
    const rootDir = await createReactFixture();
    let timerAdvanced = false;

    await runAudit(rootDir, {
      rules: [
        createRule({
          id: "schedule-timer",
          run: () => {
            setImmediate(() => {
              timerAdvanced = true;
            });

            return { status: "pass" };
          },
        }),
        createRule({ id: "next-synchronous-rule" }),
      ],
    });

    expect(timerAdvanced).toBe(true);
  });

  it("isolates a throwing rule into a degraded, unscored finding", async () => {
    const rootDir = await createReactFixture();

    const report = await runAudit(rootDir, {
      rules: [
        createRule({
          id: "throwing-rule",
          maxScore: 10,
          run: () => {
            throw new RangeError(
              `Maximum call stack size exceeded in ${rootDir}/src/huge.tsx`
            );
          },
        }),
        createRule({ id: "async-throwing-rule", run: () => Promise.reject(1) }),
        createRule({ id: "passing-rule" }),
      ],
    });

    expect(() => AuditReportSchema.parse(report)).not.toThrow();
    expect(report.findings.map((finding) => finding.id)).toEqual([
      "throwing-rule",
      "async-throwing-rule",
      "passing-rule",
    ]);
    expect(report.findings[0]).toMatchObject({
      confidence: "low",
      impactsScore: false,
      maxScore: 0,
      score: 0,
      status: "not-applicable",
    });
    expect(report.findings[2]?.status).toBe("pass");
    expect(report.score).toBe(100);
    expect(report.coverage.source).toBe("partial");
    expect(report.warnings).toEqual([
      "components.json was not found; shadcn detection confidence is low.",
      "Rule throwing-rule could not complete (RangeError); its result is excluded from the score.",
      "Rule async-throwing-rule could not complete (Error); its result is excluded from the score.",
    ]);
    expect(JSON.stringify(report)).not.toContain(rootDir);
  });

  it("fails the scan when shared project preparation fails", async () => {
    const rootDir = await createReactFixture();
    let ruleRan = false;
    const preparationError = new RangeError("Maximum call stack size exceeded");

    await expect(
      runAudit(rootDir, {
        prepareProject: () => Promise.reject(preparationError),
        rules: [
          createRule({
            id: "passing-rule",
            run: () => {
              ruleRan = true;
              return { status: "pass" };
            },
          }),
        ],
      })
    ).rejects.toBe(preparationError);
    expect(ruleRan).toBe(false);
  });

  it("prepares the project once before any rule runs", async () => {
    const rootDir = await createReactFixture();
    const events: string[] = [];

    await runAudit(rootDir, {
      prepareProject: () => {
        events.push("prepare");
        return Promise.resolve();
      },
      rules: [
        createRule({
          id: "first-rule",
          run: () => {
            events.push("first-rule");
            return { status: "pass" };
          },
        }),
        createRule({
          id: "second-rule",
          run: () => {
            events.push("second-rule");
            return { status: "pass" };
          },
        }),
      ],
    });

    expect(events).toEqual(["prepare", "first-rule", "second-rule"]);
  });

  it("does not degrade coverage-sensitive rules that run after a failed rule", async () => {
    const fixture = await createRuleFixture();
    tempDirs.push(fixture.rootDir);
    await fixture.write(
      "src/App.tsx",
      'export function App() { return <><nav aria-label="Primary">Primary</nav><nav aria-label="Account">Account</nav></>; }'
    );

    const report = await runAudit(fixture.rootDir, {
      rules: [
        createRule({
          id: "throwing-rule",
          run: () => {
            throw new TypeError("Unexpected node shape");
          },
        }),
        navLandmarksHaveNamesRule,
      ],
    });
    const navFinding = report.findings.find(
      (finding) => finding.id === navLandmarksHaveNamesRule.id
    );

    expect(navFinding).toMatchObject({
      impactsScore: true,
      status: "pass",
    });
    expect(navFinding?.score).toBe(navFinding?.maxScore);
    expect(navFinding?.maxScore).toBeGreaterThan(0);
    expect(report.coverage.source).toBe("partial");
    expect(report.warnings).toContain(
      "Rule throwing-rule could not complete (TypeError); its result is excluded from the score."
    );
  });

  it("still propagates cancellation raised inside a rule", async () => {
    const rootDir = await createReactFixture();
    const controller = new AbortController();
    const deadlineError = new Error("Hosted deadline reached");
    const abortError = new DOMException("Aborted", "AbortError");

    await expect(
      runAudit(rootDir, {
        rules: [
          createRule({
            run: () => {
              controller.abort(deadlineError);
              throw new Error("Rule observed the abort");
            },
          }),
        ],
        signal: controller.signal,
      })
    ).rejects.toBe(deadlineError);
    await expect(
      runAudit(rootDir, {
        rules: [
          createRule({
            run: () => {
              throw abortError;
            },
          }),
        ],
      })
    ).rejects.toBe(abortError);
  });

  it("validates the JSON report contract", async () => {
    const rootDir = await createReactFixture();
    await writeFixtureFile(
      rootDir,
      "components.json",
      '{"style":"default","aliases":{}}\n'
    );

    const report = await runAudit(rootDir, {
      rules: [
        createRule({
          id: "passing-rule",
          run: () => ({
            evidence: [
              {
                filePath: path.join(rootDir, "src", "App.tsx"),
                line: 1,
                message: "App entry inspected.",
              },
            ],
            status: "pass",
          }),
        }),
      ],
      rulesetVersion: "test-rules-v1",
    });

    expect(() => AuditReportSchema.parse(report)).not.toThrow();
    expect(report.schemaVersion).toBe(AUDIT_REPORT_SCHEMA_VERSION);
    expect(report.engineVersion).toBe(ENGINE_VERSION);
    expect(report.rulesetVersion).toBe("test-rules-v1");
    expect(report.scope.categories).toEqual([
      "foundation",
      "interaction",
      "states",
      "accessibility",
      "forms",
      "production-polish",
    ]);
    expect(report.coverage.source).toBe("complete");
    expect(report.score).toBe(100);
    expect(report.grade).toBe("A");
    expect(report.framework.adapter).toBe("generic-react");
    expect(report.agentHandoff.actionables).toEqual([]);
    expect(report.agentHandoff.goal).toContain(
      "Keep audit-fixture's shadscan score at 100/100"
    );
    expect(report.findings[0]?.evidence[0]?.filePath).toBe("src/App.tsx");
    expect(report.shadcn.configPath).toBe("components.json");
    expect(report.agentHandoff.context).toContain(
      "shadcn confidence: high; config: components.json"
    );
    expect(
      AuditReportSchema.safeParse({
        ...report,
        shadcn: { ...report.shadcn, configPath: "/tmp/components.json" },
      }).success
    ).toBe(false);
    expect(
      AuditReportSchema.safeParse({
        ...report,
        findings: [
          {
            ...report.findings[0],
            evidence: [
              {
                filePath: "..\\secret.txt",
                message: "Invalid path.",
              },
            ],
          },
        ],
      }).success
    ).toBe(false);
  });

  it("does not expose evidence paths outside the project", async () => {
    const rootDir = await createReactFixture();

    const report = await runAudit(rootDir, {
      rules: [
        createRule({
          run: () => ({
            evidence: [
              {
                filePath: path.join(rootDir, "..", "secret.txt"),
                message: "External file inspected.",
              },
            ],
            status: "fail",
          }),
        }),
      ],
    });

    expect(report.findings[0]?.evidence).toEqual([
      { message: "External file inspected." },
    ]);
  });

  it("weights scored findings without letting advisories affect the denominator", async () => {
    const rootDir = await createReactFixture();

    const report = await runAudit(rootDir, {
      rules: [
        createRule({
          category: "foundation",
          id: "foundation-pass",
          run: () => ({ status: "pass" }),
        }),
        createRule({
          category: "interaction",
          id: "interaction-fail",
          run: () => ({ status: "fail" }),
        }),
        createRule({
          category: "states",
          confidence: "low",
          id: "states-advisory",
          run: () => ({ confidence: "low", status: "fail" }),
        }),
      ],
    });

    expect(report.findings.map((finding) => finding.status)).toEqual([
      "pass",
      "fail",
      "advisory",
    ]);
    expect(report.score).toBe(50);
    expect(report.grade).toBe("F");
    expect(
      report.categories.find((category) => category.id === "states")?.applicable
    ).toBe(false);
    expect(report.agentHandoff.suggestedSkills).toEqual([
      "shadscan",
      "diagnose",
    ]);
    expect(
      report.agentHandoff.actionables.map((actionable) => ({
        findingId: actionable.findingId,
        disposition: actionable.disposition,
        priority: actionable.priority,
        scoreImpact: actionable.scoreImpact,
        status: actionable.status,
      }))
    ).toEqual([
      {
        disposition: "fix",
        findingId: "interaction-fail",
        priority: "P1",
        scoreImpact: 10,
        status: "fail",
      },
      {
        disposition: "verify",
        findingId: "states-advisory",
        priority: "P2",
        scoreImpact: 0,
        status: "advisory",
      },
    ]);
    expect(report.agentHandoff.actionables[0]?.acceptanceCriteria[0]).toBe(
      "The shadscan finding `interaction-fail` reports pass when rerun with the same ruleset and category scope."
    );
    expect(report.agentHandoff.actionables[1]?.acceptanceCriteria).toContain(
      "Do not edit solely to force a score-neutral static advisory to report pass; it may remain advisory after successful verification."
    );
    expect(report.agentHandoff.verification).toEqual({
      projectGates: ["pnpm check", "pnpm build"],
      shadscanCommand: `pnpm dlx @shadscan/cli@${ENGINE_VERSION} --json`,
    });
  });

  it("groups related fixes and marks optional infrastructure as a product decision", async () => {
    const rootDir = await createReactFixture();

    const report = await runAudit(rootDir, {
      rules: [
        createRule({
          category: "accessibility",
          id: "forms-have-labels",
          severity: "error",
          run: () => ({ status: "fail" }),
        }),
        createRule({
          category: "forms",
          id: "invalid-fields-associated-with-errors",
          severity: "error",
          run: () => ({ status: "fail" }),
        }),
        createRule({
          category: "interaction",
          id: "command-menu-present",
          run: () => ({ status: "fail" }),
        }),
        createRule({
          category: "interaction",
          id: "command-menu-hotkey-present",
          run: () => ({ status: "fail" }),
        }),
      ],
    });

    expect(
      report.agentHandoff.workItems.map((workItem) => ({
        disposition: workItem.disposition,
        findingIds: workItem.findingIds,
        id: workItem.id,
        priority: workItem.priority,
      }))
    ).toEqual([
      {
        disposition: "fix",
        findingIds: [
          "forms-have-labels",
          "invalid-fields-associated-with-errors",
        ],
        id: "form-field-accessibility",
        priority: "P0",
      },
      {
        disposition: "decide",
        findingIds: ["command-menu-present", "command-menu-hotkey-present"],
        id: "command-menu",
        priority: "P1",
      },
    ]);
    expect(report.agentHandoff.workItems[1]?.acceptanceCriteria).toContain(
      "Do not add unused infrastructure solely to increase the audit score."
    );
    expect(report.agentHandoff.goal).toContain(
      "making explicit product decisions"
    );
  });

  it("keeps mixed product decisions and fixes in separate work items", async () => {
    const rootDir = await createReactFixture();

    const report = await runAudit(rootDir, {
      rules: [
        createRule({
          category: "states",
          id: "toast-provider-present",
          run: () => ({ status: "fail" }),
        }),
        createRule({
          category: "states",
          id: "toast-provider-mounted",
          run: () => ({ status: "fail" }),
        }),
        createRule({
          category: "accessibility",
          id: "status-messages-announced",
          run: () => ({ status: "fail" }),
        }),
      ],
    });

    expect(
      report.agentHandoff.workItems.map((workItem) => ({
        disposition: workItem.disposition,
        findingIds: workItem.findingIds,
        id: workItem.id,
      }))
    ).toEqual([
      {
        disposition: "fix",
        findingIds: ["status-messages-announced"],
        id: "status-messages-announced",
      },
      {
        disposition: "decide",
        findingIds: ["toast-provider-present", "toast-provider-mounted"],
        id: "transient-feedback-decide",
      },
    ]);
    expect(report.agentHandoff.workItems[0]?.acceptanceCriteria[0]).toContain(
      "`status-messages-announced` reports pass"
    );
    expect(
      report.agentHandoff.workItems[1]?.acceptanceCriteria[0]
    ).not.toContain("status-messages-announced");
  });

  it("discovers namespaced test gates without including lifecycle hooks", async () => {
    const rootDir = await createReactFixture();
    await writeFixtureFile(
      rootDir,
      "package.json",
      `${JSON.stringify(
        {
          dependencies: { react: "19.2.4" },
          name: "audit-fixture",
          scripts: {
            build: "vite build",
            "cli:test": "pnpm --filter ./packages/cli test",
            pretest: "pnpm build",
            "pretest:api": "pnpm build",
            test: "vitest run",
            "test:api": "vitest run test/api",
            "test:web": "vitest run test/web",
          },
        },
        null,
        2
      )}\n`
    );

    const report = await runAudit(rootDir, {
      rules: [createRule({ id: "passing-rule" })],
    });

    expect(report.agentHandoff.verification.projectGates).toEqual([
      "pnpm test",
      "pnpm build",
      "pnpm cli:test",
      "pnpm test:api",
      "pnpm test:web",
    ]);
  });

  it("targets the selected monorepo app in handoff commands", async () => {
    const sourceRoot = await createFixture();
    const projectRoot = path.join(sourceRoot, "apps", "web; touch compromised");
    await writeFixtureFile(
      sourceRoot,
      "package.json",
      `${JSON.stringify({ packageManager: "pnpm@11.15.1", private: true })}\n`
    );
    await writeFixtureFile(
      projectRoot,
      "package.json",
      `${JSON.stringify({
        dependencies: { react: "19.2.4" },
        name: "web-app",
        scripts: { build: "next build", test: "vitest run" },
      })}\n`
    );

    const report = await runAudit(projectRoot, {
      filesystemRoot: sourceRoot,
      rules: [createRule({ id: "passing-rule" })],
    });

    expect(report.agentHandoff.verification.projectGates).toEqual([
      "pnpm --dir './apps/web; touch compromised' test",
      "pnpm --dir './apps/web; touch compromised' build",
    ]);
    expect(report.agentHandoff.verification.shadscanCommand).toBe(
      `pnpm dlx @shadscan/cli@${ENGINE_VERSION} './apps/web; touch compromised' --json`
    );
    expect(report.agentHandoff.context).toContain(
      "Selected project directory: apps/web; touch compromised (relative to the package-manager root)"
    );
  });

  it("bounds namespaced test gates and rejects unsafe script names", async () => {
    const rootDir = await createReactFixture();
    const safeTestScripts = Object.fromEntries(
      Array.from({ length: 24 }, (_, index) => [
        `test:suite-${String(index).padStart(2, "0")}`,
        "vitest run",
      ])
    );
    await writeFixtureFile(
      rootDir,
      "package.json",
      `${JSON.stringify(
        {
          dependencies: { react: "19.2.4" },
          name: "audit-fixture",
          scripts: {
            ...safeTestScripts,
            "test:escape; touch compromised": "vitest run",
            [`test:${"x".repeat(65)}`]: "vitest run",
          },
        },
        null,
        2
      )}\n`
    );

    const report = await runAudit(rootDir, {
      rules: [createRule({ id: "passing-rule" })],
    });

    expect(report.agentHandoff.verification.projectGates).toHaveLength(20);
    expect(report.agentHandoff.verification.projectGates).toEqual(
      Array.from(
        { length: 20 },
        (_, index) => `pnpm test:suite-${String(index).padStart(2, "0")}`
      )
    );
  });

  it("names the executable when generating a Bun verification command", async () => {
    const rootDir = await createReactFixture("bun");

    const report = await runAudit(rootDir, {
      rules: [createRule({ id: "passing-rule" })],
    });

    expect(report.agentHandoff.verification.shadscanCommand).toBe(
      `bunx @shadscan/cli@${ENGINE_VERSION} --json`
    );
  });

  it("names the executable when generating a Yarn verification command", async () => {
    const rootDir = await createReactFixture("yarn");

    const report = await runAudit(rootDir, {
      rules: [createRule({ id: "passing-rule" })],
    });

    expect(report.agentHandoff.verification.shadscanCommand).toBe(
      `yarn dlx --package @shadscan/cli@${ENGINE_VERSION} shadscan --json`
    );
  });

  it("does not let low-confidence failures reduce the main score", async () => {
    const rootDir = await createReactFixture();

    const report = await runAudit(rootDir, {
      rules: [
        createRule({
          confidence: "low",
          id: "low-confidence-fail",
          run: () => ({ confidence: "low", status: "fail" }),
        }),
      ],
    });

    expect(report.findings[0]?.status).toBe("advisory");
    expect(report.findings[0]?.impactsScore).toBe(false);
    expect(report.score).toBeNull();
    expect(report.grade).toBeNull();
  });

  it("keeps a perfect-score handoff neutral when only advisories remain", async () => {
    const rootDir = await createReactFixture();

    const report = await runAudit(rootDir, {
      rules: [
        createRule({ id: "passing-rule" }),
        createRule({
          confidence: "low",
          id: "advisory-rule",
          run: () => ({ confidence: "low", status: "fail" }),
        }),
      ],
    });

    expect(report.score).toBe(100);
    expect(report.agentHandoff.goal).toContain(
      "while verifying the score-neutral advisories"
    );
    expect(report.agentHandoff.goal).not.toContain("Raise");
  });

  it("keeps zero-point rules outside score calculations", async () => {
    const rootDir = await createReactFixture();

    const report = await runAudit(rootDir, {
      rules: [
        createRule({
          id: "score-neutral-rule",
          maxScore: 0,
          run: () => ({ status: "pass" }),
        }),
      ],
    });

    expect(report.findings[0]?.impactsScore).toBe(false);
    expect(report.categories.every((category) => !category.applicable)).toBe(
      true
    );
    expect(report.score).toBeNull();
  });

  it("filters rules by adapter", async () => {
    const rootDir = await createReactFixture();

    const report = await runAudit(rootDir, {
      rules: [
        createRule({
          adapters: ["next-app-router"],
          id: "next-only",
          run: () => ({ status: "fail" }),
        }),
        createRule({
          adapters: ["generic-react"],
          id: "generic-only",
          run: () => ({ status: "pass" }),
        }),
      ],
    });

    expect(report.findings.map((finding) => finding.id)).toEqual([
      "generic-only",
    ]);
    expect(report.score).toBe(100);
  });

  it("runs both Next adapter families for hybrid router projects", async () => {
    const rootDir = await createFixture();
    await writeFixtureFile(
      rootDir,
      "package.json",
      JSON.stringify({
        dependencies: { next: "16.2.6", react: "19.2.4" },
      })
    );
    await writeFixtureFile(
      rootDir,
      "app/page.tsx",
      "export default function AppPage() { return null }"
    );
    await writeFixtureFile(
      rootDir,
      "pages/legacy.tsx",
      "export default function LegacyPage() { return null }"
    );

    const report = await runAudit(rootDir, {
      rules: [
        createRule({ adapters: ["next-app-router"], id: "app-rule" }),
        createRule({ adapters: ["next-pages-router"], id: "pages-rule" }),
        createRule({
          adapters: ["next-hybrid-router"],
          id: "hybrid-rule",
        }),
        createRule({ adapters: ["vite-react"], id: "vite-rule" }),
      ],
    });

    expect(report.framework.adapter).toBe("next-hybrid-router");
    expect(report.findings.map((finding) => finding.id)).toEqual([
      "app-rule",
      "pages-rule",
      "hybrid-rule",
    ]);
  });

  it("filters rules by category", async () => {
    const rootDir = await createReactFixture();

    const report = await runAudit(rootDir, {
      category: "accessibility",
      rules: [
        createRule({
          category: "foundation",
          id: "foundation-rule",
          run: () => ({ status: "fail" }),
        }),
        createRule({
          category: "accessibility",
          id: "accessibility-rule",
          run: () => ({ status: "pass" }),
        }),
      ],
    });

    expect(report.findings.map((finding) => finding.id)).toEqual([
      "accessibility-rule",
    ]);
    expect(report.score).toBe(100);
  });

  it("rounds the overall weighted score only once", async () => {
    const rootDir = await createReactFixture();
    const categories = ["foundation", "interaction", "states"] as const;
    const rules = categories.flatMap((category) => [
      createRule({
        category,
        id: `${category}-pass`,
        run: () => ({ status: "pass" }),
      }),
      createRule({
        category,
        id: `${category}-fail-one`,
        run: () => ({ status: "fail" }),
      }),
      createRule({
        category,
        id: `${category}-fail-two`,
        run: () => ({ status: "fail" }),
      }),
    ]);

    const report = await runAudit(rootDir, { rules });

    expect(report.score).toBe(33);
    const activeCategoryScore = report.categories
      .filter((category) => category.applicable)
      .reduce((total, category) => total + category.score, 0);
    expect(activeCategoryScore).toBeCloseTo(20, 10);
  });
});

describe("createAuditReport", () => {
  it("returns an unassessed result when no scored rules apply", () => {
    const project: ProjectDiscovery = {
      dependencies: {},
      framework: {
        adapter: "generic-react",
        evidence: [],
      },
      packageManager: "unknown",
      packageManagerRoot: "/tmp",
      packageName: null,
      paths: {
        appDir: null,
        astroPagesDir: null,
        bladeRootView: null,
        inertiaPagesDir: null,
        packageJson: "/tmp/package.json",
        pagesDir: null,
        reactRouterAppDir: null,
        reactRouterRoot: null,
        routesDir: null,
        srcDir: null,
        tailwindCss: null,
        tsconfig: null,
        viteEntry: null,
      },
      rootDir: "/tmp",
      selectedProjectPath: ".",
      scripts: {},
      shadcn: {
        aliases: {},
        configPath: null,
        confidence: "low",
        style: null,
      },
      sourceCoverage: "complete",
      versions: {
        astro: null,
        inertia: null,
        laravel: null,
        next: null,
        react: null,
        reactRouter: null,
        tanstackStart: null,
        vite: null,
      },
      warnings: [],
    };

    const report = createAuditReport({
      durationMs: 0,
      findings: [],
      project,
    });

    expect(report.score).toBeNull();
    expect(report.grade).toBeNull();
    expect(report.agentHandoff.goal).toContain("score is unassessed");
    expect(report.categories.every((category) => !category.applicable)).toBe(
      true
    );
  });
});
