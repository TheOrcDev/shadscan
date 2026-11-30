import { describe, expect, it } from "vitest";
import { statusMessagesAnnouncedRule } from "../src/rules/status-messages-announced";
import { createRuleFixture, runRule } from "./rule-fixture";

describe("status-messages-announced", () => {
  it("does not treat text-free loading placeholders as status messages", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/orders.tsx",
        `
          export function Orders() {
            const { data, isLoading } = useOrders();
            return isLoading ? <Skeleton className="h-40" /> : <OrderTable rows={data} />;
          }
        `
      );
      await fixture.write(
        "src/projects.tsx",
        `
          export function Projects() {
            const query = useProjects();
            return (
              <section>
                {query.isPending ? (
                  <div className="grid gap-2"><Skeleton /><Skeleton /></div>
                ) : (
                  <h2>Projects</h2>
                )}
                <Button disabled={query.isPending}>
                  {query.isPending ? <Loader2 className="animate-spin" /> : "Refresh"}
                </Button>
              </section>
            );
          }
        `
      );

      expect(
        (await runRule(fixture.rootDir, statusMessagesAnnouncedRule)).status
      ).toBe("not-applicable");
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires an announcement for loading branches that render text", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/orders.tsx",
        `
          export function Orders() {
            const { data, isLoading } = useOrders();
            return isLoading ? <p>Loading orders…</p> : <OrderTable rows={data} />;
          }
        `
      );
      const finding = await runRule(
        fixture.rootDir,
        statusMessagesAnnouncedRule
      );
      expect(finding.status).toBe("fail");
      expect(finding.evidence[0]?.filePath).toBe("src/orders.tsx");
      expect(finding.evidence[0]?.line).toBe(4);

      await fixture.write(
        "src/orders.tsx",
        `
          export function Orders() {
            const { data, isLoading } = useOrders();
            return isLoading ? <p role="status">Loading orders…</p> : <OrderTable rows={data} />;
          }
        `
      );
      expect(
        (await runRule(fixture.rootDir, statusMessagesAnnouncedRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("follows negated flags, strings, templates and message-shaped values", async () => {
    const loadingBranches = [
      'return !isPending ? <Form /> : "Saving…";',
      "return form.data && !isLoading ? <List /> : <p>Loading orders</p>;",
      "return form.isFetching || isLoading ? <p>Loading orders</p> : <List />;",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: fixture source text
      "return <span>{isPending ? `Saving ${name}…` : null}</span>;",
      "return <span>{isLoading ? pendingMessage : null}</span>;",
      'return <span>{form.isPending ? t("saving") : t("save")}</span>;',
      "return isLoading ? <><Spinner /> Loading</> : <Table />;",
    ];

    for (const loadingBranch of loadingBranches) {
      const fixture = await createRuleFixture();

      try {
        await fixture.write(
          "src/save.tsx",
          `export function Save({ form, name, pendingMessage }) { ${loadingBranch} }`
        );
        expect(
          (await runRule(fixture.rootDir, statusMessagesAnnouncedRule)).status,
          loadingBranch
        ).toBe("fail");
      } finally {
        await fixture.cleanup();
      }
    }
  });

  it("ignores text that renders only after loading finishes", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/profile.tsx",
        `
          export function Profile() {
            const { isLoading } = useProfile();
            return !isLoading ? <p>Welcome back</p> : <Skeleton />;
          }
        `
      );
      expect(
        (await runRule(fixture.rootDir, statusMessagesAnnouncedRule)).status
      ).toBe("not-applicable");
    } finally {
      await fixture.cleanup();
    }
  });

  it("accepts an accessible toast channel for loading text", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/save.tsx",
        `
          export function Save() {
            const mutation = useSave({ onSuccess: () => toast.success("Saved") });
            return <Button>{mutation.isPending ? "Saving…" : "Save"}</Button>;
          }
        `
      );
      expect(
        (await runRule(fixture.rootDir, statusMessagesAnnouncedRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("keeps explicit status message state in scope", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/orders.tsx",
        `
          export function Orders() {
            const { isLoading } = useOrders();
            return isLoading ? <Skeleton /> : <OrderTable />;
          }

          export function Save() {
            const [statusMessage, setStatus] = useState("");
            return <p>{statusMessage}</p>;
          }
        `
      );
      const finding = await runRule(
        fixture.rootDir,
        statusMessagesAnnouncedRule
      );
      expect(finding.status).toBe("fail");
      expect(finding.evidence[0]?.line).toBe(8);
    } finally {
      await fixture.cleanup();
    }
  });
});
