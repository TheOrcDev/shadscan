import { describe, expect, it } from "vitest";
import { asyncActionPendingStateRule } from "../src/rules/async-action-pending-state";
import { emptyStatePresentRule } from "../src/rules/empty-state-present";
import { errorStateRetryPresentRule } from "../src/rules/error-state-retry-present";
import { notFoundRecoveryPresentRule } from "../src/rules/not-found-recovery-present";
import { routeLoadingBoundaryPresentRule } from "../src/rules/route-loading-boundary-present";
import { suspenseFallbackUsefulRule } from "../src/rules/suspense-fallback-useful";
import { toastProviderMountedRule } from "../src/rules/toast-provider-mounted";
import { createRuleFixture, runRule } from "./rule-fixture";

describe("state rules", () => {
  it("requires loading coverage for runtime-dynamic Next routes", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/dashboard/page.tsx",
        'export const dynamic = "force-dynamic"; export default async function Page() { const data = await loadData(); return <main>{data}</main>; }'
      );
      expect(
        (await runRule(fixture.rootDir, routeLoadingBoundaryPresentRule)).status
      ).toBe("fail");

      await fixture.write(
        "app/dashboard/loading.tsx",
        "export default function Loading() { return <Skeleton />; }"
      );
      expect(
        (await runRule(fixture.rootDir, routeLoadingBoundaryPresentRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("distinguishes dynamic rendering from static generation and event handlers", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/blog/[slug]/page.tsx",
        `
          export function generateStaticParams() { return [{ slug: "hello" }]; }
          export default async function Page() {
            const post = await getPost();
            return <article>{post.title}</article>;
          }
        `
      );
      await fixture.write(
        "app/unsubscribe/page.tsx",
        `
          "use client";
          export default function Page() {
            async function onClick() { await unsubscribe(); }
            return <button onClick={onClick}>Unsubscribe</button>;
          }
        `
      );
      await fixture.write(
        "app/videos/page.tsx",
        `
          export const dynamic = "force-dynamic";
          export default async function Page() {
            const videos = await getVideos();
            return <main>{videos.length}</main>;
          }
        `
      );

      const finding = await runRule(
        fixture.rootDir,
        routeLoadingBoundaryPresentRule
      );
      expect(finding.status).toBe("fail");
      expect(finding.evidence[0]?.filePath).toContain("app/videos/page.tsx");

      await fixture.write(
        "app/videos/loading.tsx",
        "export default function Loading() { return <p>Loading videos...</p>; }"
      );
      expect(
        (await runRule(fixture.rootDir, routeLoadingBoundaryPresentRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("recognizes strong Next runtime-dynamic signals", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/search/page.tsx",
        "export const revalidate = 0; export default function Page() { return <main />; }"
      );
      expect(
        (await runRule(fixture.rootDir, routeLoadingBoundaryPresentRule)).status
      ).toBe("fail");

      await fixture.write(
        "app/search/page.tsx",
        'import { headers as getHeaders } from "next/headers"; export default async function Page() { const values = await getHeaders(); return <main>{values.get("host")}</main>; }'
      );
      expect(
        (await runRule(fixture.rootDir, routeLoadingBoundaryPresentRule)).status
      ).toBe("fail");

      await fixture.write(
        "app/search/page.tsx",
        "export default async function Page({ searchParams }) { const query = await searchParams; return <main>{query.q}</main>; }"
      );
      expect(
        (await runRule(fixture.rootDir, routeLoadingBoundaryPresentRule)).status
      ).toBe("fail");

      await fixture.write(
        "app/search/page.tsx",
        "export default async function Page() { const data = await loadData(); return <main>{data}</main>; }"
      );
      expect(
        (await runRule(fixture.rootDir, routeLoadingBoundaryPresentRule)).status
      ).toBe("not-applicable");
    } finally {
      await fixture.cleanup();
    }
  });

  it("detects dynamic arrow pages and namespaced request APIs", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });
    const expectDynamicFailure = async (signal: string) => {
      const finding = await runRule(
        fixture.rootDir,
        routeLoadingBoundaryPresentRule
      );
      expect(finding.status).toBe("fail");
      expect(finding.evidence[0]?.message).toContain(signal);
    };

    try {
      await fixture.write(
        "app/search/page.tsx",
        "const Page = async ({ searchParams }) => { const query = await searchParams; return <main>{query.q}</main>; }; export default Page;"
      );
      await expectDynamicFailure("searchParams consumption");

      await fixture.write(
        "app/search/page.tsx",
        'import * as h from "next/headers"; export default async function Page() { const store = await h.cookies(); return <main>{store.get("theme")?.value}</main>; }'
      );
      await expectDynamicFailure("h.cookies()");

      await fixture.write(
        "app/search/page.tsx",
        'import { cookies } from "next/headers"; async function Greeting() { const store = await cookies(); return <p>{store.get("name")?.value}</p>; } export default function Page() { return <main><Greeting /></main>; }'
      );
      await expectDynamicFailure("cookies()");
    } finally {
      await fixture.cleanup();
    }
  });

  it("detects request APIs called from imported child components", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: { baseUrl: ".", paths: { "@/*": ["./*"] } },
        })
      );
      await fixture.write(
        "components/user-menu.tsx",
        'import { headers } from "next/headers"; export async function UserMenu() { const values = await headers(); return <nav>{values.get("x-user")}</nav>; }'
      );
      await fixture.write(
        "components/account-shell.tsx",
        'import { UserMenu } from "@/components/user-menu"; export function AccountShell({ children }) { return <div><UserMenu />{children}</div>; }'
      );
      await fixture.write(
        "app/account/page.tsx",
        'import { AccountShell } from "@/components/account-shell"; export default function Page() { return <AccountShell><h1>Account</h1></AccountShell>; }'
      );

      const finding = await runRule(
        fixture.rootDir,
        routeLoadingBoundaryPresentRule
      );
      expect(finding.status).toBe("fail");
      expect(finding.evidence[0]?.message).toContain(
        "headers() in components/user-menu.tsx"
      );
      expect(finding.evidence[0]?.filePath).toContain("app/account/page.tsx");

      await fixture.write(
        "app/account/page.tsx",
        'import { Suspense } from "react"; import { AccountShell } from "@/components/account-shell"; export default function Page() { return <Suspense fallback={<p>Loading account…</p>}><AccountShell><h1>Account</h1></AccountShell></Suspense>; }'
      );
      expect(
        (await runRule(fixture.rootDir, routeLoadingBoundaryPresentRule)).status
      ).toBe("pass");

      await fixture.write(
        "components/user-menu.tsx",
        'import { cookies } from "next/headers"; export function UserMenu() { async function signOut() { "use server"; (await cookies()).delete("session"); } return <form action={signOut}><button type="submit">Sign out</button></form>; }'
      );
      await fixture.write(
        "app/account/page.tsx",
        'import { AccountShell } from "@/components/account-shell"; export default function Page() { return <AccountShell><h1>Account</h1></AccountShell>; }'
      );
      expect(
        (await runRule(fixture.rootDir, routeLoadingBoundaryPresentRule)).status
      ).toBe("not-applicable");
    } finally {
      await fixture.cleanup();
    }
  });

  it("rejects empty Suspense fallbacks", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/App.tsx",
        "export function App() { return <Suspense fallback={null}><Dashboard /></Suspense>; }"
      );
      expect(
        (await runRule(fixture.rootDir, suspenseFallbackUsefulRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/App.tsx",
        "export function App() { return <Suspense fallback={false}><Dashboard /></Suspense>; }"
      );
      expect(
        (await runRule(fixture.rootDir, suspenseFallbackUsefulRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/App.tsx",
        "export function App() { return <Suspense fallback={0}><Dashboard /></Suspense>; }"
      );
      expect(
        (await runRule(fixture.rootDir, suspenseFallbackUsefulRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/App.tsx",
        "export function App({ fallback }) { return <Suspense fallback={fallback}><Dashboard /></Suspense>; }"
      );
      expect(
        (await runRule(fixture.rootDir, suspenseFallbackUsefulRule)).status
      ).toBe("advisory");

      await fixture.write(
        "src/App.tsx",
        "export function App() { return <Suspense fallback={<Skeleton />}><Dashboard /></Suspense>; }"
      );
      expect(
        (await runRule(fixture.rootDir, suspenseFallbackUsefulRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("checks namespaced Suspense and dynamic fragment fallbacks", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/App.tsx",
        'import * as React from "react"; export function App() { return <React.Suspense fallback={null}><Dashboard /></React.Suspense>; }'
      );
      expect(
        (await runRule(fixture.rootDir, suspenseFallbackUsefulRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/App.tsx",
        "export function App({ skeleton }) { return <Suspense fallback={<>{skeleton}</>}><Dashboard /></Suspense>; }"
      );
      expect(
        (await runRule(fixture.rootDir, suspenseFallbackUsefulRule)).status
      ).toBe("advisory");

      await fixture.write(
        "src/App.tsx",
        'export function App() { return <Suspense fallback={<>{"Loading"}</>}><Dashboard /></Suspense>; }'
      );
      expect(
        (await runRule(fixture.rootDir, suspenseFallbackUsefulRule)).status
      ).toBe("pass");

      await fixture.write(
        "src/App.tsx",
        "export function App() { return <Suspense fallback={<>{null}</>}><Dashboard /></Suspense>; }"
      );
      expect(
        (await runRule(fixture.rootDir, suspenseFallbackUsefulRule)).status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires empty states for recognizable data collections", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/projects.tsx",
        "export function Projects({ projects }) { return <ul>{projects.map((project) => <li>{project.name}</li>)}</ul>; }"
      );
      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/projects.tsx",
        "export function Projects({ projects }) { if (projects.length === 0) return <Empty>No projects yet</Empty>; return <ul>{projects.map((project) => <li>{project.name}</li>)}</ul>; }"
      );
      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires collection-shaped use of query data", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/profile.tsx",
        'export function Profile() { const { data: user } = useQuery({ queryKey: ["me"], queryFn: fetchMe }); return <Card>{user?.name}</Card>; }'
      );
      await fixture.write(
        "src/settings.tsx",
        'export function Settings() { const settings = useQuery({ queryKey: ["settings"] }); return <p>{settings.data?.theme.length}</p>; }'
      );
      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("not-applicable");

      const listScenarios = [
        'const { data: posts } = useQuery({ queryKey: ["posts"] }); return <ul>{posts?.map((post) => <li key={post.id}>{post.title}</li>)}</ul>;',
        'const query = useQuery({ queryKey: ["posts"] }); const rows = query.data?.filter(isVisible) ?? []; return <PostTable rows={rows} />;',
        "const { data } = api.post.all.useQuery(); return <p>{data.length} posts</p>;",
        'const { data } = useInfiniteQuery({ queryKey: ["feed"] }); return <Feed pages={data?.pages} />;',
      ];

      for (const scenario of listScenarios) {
        await fixture.write(
          "src/posts.tsx",
          `export function Posts() { ${scenario} }`
        );
        const finding = await runRule(fixture.rootDir, emptyStatePresentRule);
        expect(finding.status, scenario).toBe("fail");
        expect(finding.evidence[0]?.filePath, scenario).toBe("src/posts.tsx");
      }

      await fixture.write(
        "src/posts.tsx",
        'export function Posts() { const { data: posts = [] } = useQuery({ queryKey: ["posts"] }); if (posts.length === 0) return <Empty>No posts yet</Empty>; return <ul>{posts.map((post) => <li key={post.id}>{post.title}</li>)}</ul>; }'
      );
      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("recognizes common collection names and their empty states", async () => {
    for (const name of ["items", "posts", "tasks", "products", "todos"]) {
      const fixture = await createRuleFixture();

      try {
        await fixture.write(
          "src/list.tsx",
          `export function List({ ${name} }) { return <ul>{${name}.map((entry) => <li key={entry.id}>{entry.label}</li>)}</ul>; }`
        );
        expect(
          (await runRule(fixture.rootDir, emptyStatePresentRule)).status,
          name
        ).toBe("fail");

        await fixture.write(
          "src/list.tsx",
          `export function List({ ${name} }) { if (!${name}.length) return <p>No ${name} yet</p>; return <ul>{${name}.map((entry) => <li key={entry.id}>{entry.label}</li>)}</ul>; }`
        );
        expect(
          (await runRule(fixture.rootDir, emptyStatePresentRule)).status,
          name
        ).toBe("pass");
      } finally {
        await fixture.cleanup();
      }
    }
  });

  it("ignores collections mapped into navigation and menu containers", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/nav-main.tsx",
        "export function NavMain({ items }) { return <SidebarGroup><SidebarMenu>{items.map((item) => <SidebarMenuItem key={item.title}><a href={item.url}>{item.title}</a></SidebarMenuItem>)}</SidebarMenu></SidebarGroup>; }"
      );
      await fixture.write(
        "src/project-switcher.tsx",
        "export function ProjectSwitcher({ projects }) { return <DropdownMenu><DropdownMenuContent>{projects.map((project) => <DropdownMenuItem key={project.id}>{project.name}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu>; }"
      );
      await fixture.write(
        "src/faq.tsx",
        'export function Faq({ items }) { return <Accordion type="single">{items.map((item) => <AccordionItem key={item.q} value={item.q}>{item.a}</AccordionItem>)}</Accordion>; }'
      );
      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("not-applicable");
    } finally {
      await fixture.cleanup();
    }
  });

  it("still requires empty states for collections in sidebar and tab content regions", async () => {
    const scenarios = [
      'export function Orders() { const { data: orders } = useQuery({ queryKey: ["orders"] }); return <SidebarProvider><AppSidebar /><SidebarInset><main><ul>{orders?.map((order) => <li key={order.id}>{order.id}</li>)}</ul></main></SidebarInset></SidebarProvider>; }',
      "export function Users({ users }) { return <SidebarProvider><SidebarInset><ul>{users.map((user) => <li key={user.id}>{user.name}</li>)}</ul></SidebarInset></SidebarProvider>; }",
      'export function Board() { const { data: tasks } = useQuery({ queryKey: ["tasks"] }); return <Tabs><TabsList><TabsTrigger value="open">Open</TabsTrigger></TabsList><TabsContent value="open">{tasks?.map((task) => <TaskCard key={task.id} task={task} />)}</TabsContent></Tabs>; }',
      'export function Team({ users }) { return <Tabs><TabsContent value="members"><ul>{users.map((user) => <li key={user.id}>{user.name}</li>)}</ul></TabsContent></Tabs>; }',
    ];

    for (const scenario of scenarios) {
      const fixture = await createRuleFixture();

      try {
        await fixture.write("src/page.tsx", scenario);
        expect(
          (await runRule(fixture.rootDir, emptyStatePresentRule)).status,
          scenario
        ).toBe("fail");
      } finally {
        await fixture.cleanup();
      }
    }
  });

  it("ignores collection transforms outside UI source files", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "lib/rate-limit.ts",
        "export const toDecisions = (results) => results.map((result) => ({ limit: result.limit }));"
      );
      await fixture.write(
        "lib/rate-limit.js",
        "export const toDecisions = (results) => results.map((result) => ({ limit: result.limit }));"
      );

      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("not-applicable");
    } finally {
      await fixture.cleanup();
    }
  });

  it("ignores internal collection transforms inside UI modules", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "components/charts/bar-chart.tsx",
        `
          export function BarChart({ data }) {
            const scale = useMemo(
              () => scaleBand({ domain: data.map((datum) => datum.label) }),
              [data]
            );
            return <svg aria-label="Bar chart" data-scale={scale} />;
          }
        `
      );

      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("not-applicable");

      await fixture.write(
        "components/charts/bar-chart.tsx",
        "export const chartName = 'bar';"
      );
      await fixture.write(
        "components/charts/bar.tsx",
        `
          export function BarSeries({ data }) {
            return (
              <g className="bar-series">
                {data.map((datum) => <rect height={datum.value} />)}
              </g>
            );
          }
        `
      );

      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("not-applicable");

      await fixture.write(
        "components/charts/bar.tsx",
        "export const chartName = 'bar';"
      );
      await fixture.write(
        "components/charts/tooltip/tooltip-content.tsx",
        `
          export function TooltipContent({ rows }) {
            return <div>{rows.map((row) => <span>{row.label}</span>)}</div>;
          }
        `
      );

      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("not-applicable");
    } finally {
      await fixture.cleanup();
    }
  });

  it("does not mistake URL state or table composition for data collections", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/url-state.ts",
        'import { useQueryStates } from "nuqs"; export const useFilters = () => useQueryStates({ query: parseAsString });'
      );
      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("not-applicable");

      await fixture.write("src/url-state.ts", "export const value = 'static';");
      await fixture.write(
        "src/Showcase.tsx",
        "export function Showcase() { return <TableBody><TableRow><TableCell>Static documentation</TableCell></TableRow></TableBody>; }"
      );
      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("not-applicable");

      await fixture.write(
        "src/Showcase.tsx",
        'const items = [{ label: "Home" }]; export function Showcase() { return <nav>{items.map((item) => <a href="/" key={item.label}>{item.label}</a>)}</nav>; }'
      );
      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("not-applicable");

      await fixture.write(
        "src/Showcase.tsx",
        "export function Showcase({ nav }) { return <nav>{nav.items.map((item) => <a href={item.href} key={item.label}>{item.label}</a>)}</nav>; }"
      );
      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("not-applicable");

      await fixture.write(
        "src/Showcase.tsx",
        "export function Showcase({ items }) { return <nav>{items.map((item) => <a href={item.href} key={item.label}>{item.label}</a>)}</nav>; }"
      );
      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("not-applicable");

      await fixture.write(
        "src/App.tsx",
        'import { DataTable } from "./DataTable"; export function App({ data }) { return <DataTable data={data} />; }'
      );
      await fixture.write(
        "src/DataTable.tsx",
        "export function DataTable({ rows }) { return <TableBody>{rows.length ? rows.map((row) => <TableRow key={row.id} />) : <TableRow><TableCell>No results.</TableCell></TableRow>}</TableBody>; }"
      );
      expect(
        (await runRule(fixture.rootDir, emptyStatePresentRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires error states to expose a wired retry control", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/error.tsx",
        "export default function Error() { return <p>Something went wrong</p>; }"
      );
      expect(
        (await runRule(fixture.rootDir, errorStateRetryPresentRule)).status
      ).toBe("fail");

      await fixture.write(
        "app/error.tsx",
        "export default function Error({ unstable_retry }) { return <Button onClick={() => unstable_retry()}>Try again</Button>; }"
      );
      expect(
        (await runRule(fixture.rootDir, errorStateRetryPresentRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires not-found states to expose a recovery path", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/not-found.tsx",
        "export default function NotFound() { return <h1>Not found</h1>; }"
      );
      expect(
        (await runRule(fixture.rootDir, notFoundRecoveryPresentRule)).status
      ).toBe("fail");

      await fixture.write(
        "app/not-found.tsx",
        'export default function NotFound() { return <><h1>Not found</h1><Link href="/">Go home</Link></>; }'
      );
      expect(
        (await runRule(fixture.rootDir, notFoundRecoveryPresentRule)).status
      ).toBe("pass");

      await fixture.write(
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: { "@/*": ["./*"] },
          },
        })
      );
      await fixture.write(
        "components/not-found-recovery.tsx",
        'export default function NotFoundRecovery() { return <Link href="/">Go home</Link>; }'
      );
      await fixture.write(
        "app/not-found.tsx",
        'import NotFoundRecovery from "@/components/not-found-recovery"; export default function NotFound() { return <h1>Not found</h1>; }'
      );
      expect(
        (await runRule(fixture.rootDir, notFoundRecoveryPresentRule)).status
      ).toBe("fail");

      await fixture.write(
        "app/not-found.tsx",
        'import NotFoundRecovery from "@/components/not-found-recovery"; export default function NotFound() { return <NotFoundRecovery />; }'
      );
      expect(
        (await runRule(fixture.rootDir, notFoundRecoveryPresentRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("does not fail not-found recovery hidden beyond the render-tree limit", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });
    const chainLength = 40;

    try {
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: { "@/*": ["./*"] },
          },
        })
      );
      for (let index = 0; index < chainLength; index += 1) {
        await fixture.write(
          `components/step-${index}.tsx`,
          `import Step${index + 1} from "@/components/step-${index + 1}"; export default function Step${index}() { return <div><Step${index + 1} /></div>; }`
        );
      }
      await fixture.write(
        `components/step-${chainLength}.tsx`,
        `export default function Step${chainLength}() { return <Link href="/">Go home</Link>; }`
      );
      await fixture.write(
        "app/not-found.tsx",
        'import Step0 from "@/components/step-0"; export default function NotFound() { return <Step0 />; }'
      );

      const finding = await runRule(
        fixture.rootDir,
        notFoundRecoveryPresentRule
      );
      expect(finding.status).toBe("advisory");
      expect(finding.evidence[0]?.message).toContain("could not be verified");
      expect(finding.evidence[0]?.filePath).toContain("not-found.tsx");
    } finally {
      await fixture.cleanup();
    }
  });

  it("checks recovery links in a Pages Router 404 page", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "pages/404.tsx",
        'export default function NotFound() { return <><h1>Not found</h1><a href="/">Go home</a></>; }'
      );

      expect(
        (await runRule(fixture.rootDir, notFoundRecoveryPresentRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires async actions to communicate and guard pending state", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/form.tsx",
        "export function Form() { return <form onSubmit={save}><Button>Save</Button></form>; }"
      );
      expect(
        (await runRule(fixture.rootDir, asyncActionPendingStateRule)).status
      ).toBe("fail");

      await fixture.write(
        "src/form.tsx",
        'export function Form() { const { isPending } = useFormStatus(); return <form action={save}><Button disabled={isPending}>{isPending ? "Saving..." : "Save"}</Button></form>; }'
      );
      expect(
        (await runRule(fixture.rootDir, asyncActionPendingStateRule)).status
      ).toBe("pass");

      await fixture.write(
        "src/form.tsx",
        'export function Form() { const [loading] = useState(false); return <form onSubmit={save}><Button disabled={loading}>{loading ? (<HugeiconsIcon icon={Loading03Icon} />) : ("Save")}</Button></form>; }'
      );
      expect(
        (await runRule(fixture.rootDir, asyncActionPendingStateRule)).status
      ).toBe("pass");

      await fixture.write(
        "src/form.tsx",
        'export function Form() { return <form onSubmit={(event) => { event.preventDefault(); toast.promise(save(), { loading: "Saving", success: "Saved", error: "Failed" }); }}><Button>Save</Button></form>; }'
      );
      const toastFinding = await runRule(
        fixture.rootDir,
        asyncActionPendingStateRule
      );
      expect(toastFinding.status).toBe("fail");
      expect(toastFinding.evidence[0]?.message).toBe(
        "Async action handling is missing a disabled trigger while pending."
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires toast infrastructure to be mounted from the app shell", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
      sonner: "2.0.0",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }"
      );
      expect(
        (await runRule(fixture.rootDir, toastProviderMountedRule)).status
      ).toBe("fail");

      await fixture.write(
        "app/layout.tsx",
        'import { Toaster } from "@/components/toaster"; export default function Layout({ children }) { return <html><body>{children}<Toaster /></body></html>; }'
      );
      await fixture.write(
        "components/toaster.tsx",
        'export function Toaster() { return <div aria-live="polite" />; }'
      );
      expect(
        (await runRule(fixture.rootDir, toastProviderMountedRule)).status
      ).toBe("fail");

      await fixture.write(
        "app/layout.tsx",
        'import { Toaster } from "sonner"; export default function Layout({ children }) { return <html><body>{children}<Toaster /></body></html>; }'
      );
      expect(
        (await runRule(fixture.rootDir, toastProviderMountedRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("does not claim a toast is mounted when no toast runtime is installed", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }"
      );
      const finding = await runRule(fixture.rootDir, toastProviderMountedRule);
      expect(finding.status).toBe("fail");
      expect(finding.evidence[0]?.message).toContain(
        "No recognized toast runtime dependency was found"
      );
      expect(finding.evidence[0]?.message).not.toContain("is mounted");
    } finally {
      await fixture.cleanup();
    }
  });

  it("follows a mounted toaster to Radix umbrella primitives", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      "radix-ui": "1.6.0",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: { baseUrl: ".", paths: { "@/*": ["./*"] } },
        })
      );
      await fixture.write(
        "app/layout.tsx",
        'import { Toaster } from "@/components/ui/toaster"; export default function Layout({ children }) { return <html><body>{children}<Toaster /></body></html>; }'
      );
      await fixture.write(
        "components/ui/toaster.tsx",
        'import { ToastProvider, ToastViewport } from "@/components/ui/toast"; export function Toaster() { return <ToastProvider><ToastViewport /></ToastProvider>; }'
      );
      await fixture.write(
        "components/ui/toast.tsx",
        'import { Toast as ToastPrimitives } from "radix-ui"; export const ToastProvider = ToastPrimitives.Provider; export const ToastViewport = ToastPrimitives.Viewport;'
      );

      expect(
        (await runRule(fixture.rootDir, toastProviderMountedRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("follows a mounted toaster through a Vite-only alias", async () => {
    const fixture = await createRuleFixture({
      "radix-ui": "1.6.0",
      react: "19.2.4",
      vite: "7.0.0",
    });

    try {
      await fixture.write(
        "vite.config.ts",
        'import path from "node:path"; import { defineConfig } from "vite"; export default defineConfig({ resolve: { alias: { "~": path.resolve(__dirname, "./src") } } });'
      );
      await fixture.write(
        "src/main.tsx",
        'import { createRoot } from "react-dom/client"; import { Toaster } from "~/components/ui/toaster"; createRoot(document.getElementById("root")).render(<><main /><Toaster /></>);'
      );
      await fixture.write(
        "src/components/ui/toaster.tsx",
        'import { ToastProvider, ToastViewport } from "~/components/ui/toast"; export function Toaster() { return <ToastProvider><ToastViewport /></ToastProvider>; }'
      );
      await fixture.write(
        "src/components/ui/toast.tsx",
        'import { Toast as ToastPrimitives } from "radix-ui"; export const ToastProvider = ToastPrimitives.Provider; export const ToastViewport = ToastPrimitives.Viewport;'
      );

      expect(
        (await runRule(fixture.rootDir, toastProviderMountedRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("follows a mounted toaster to Base UI primitives", async () => {
    const fixture = await createRuleFixture({
      "@base-ui/react": "1.6.0",
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: { baseUrl: ".", paths: { "@/*": ["./*"] } },
        })
      );
      await fixture.write(
        "app/layout.tsx",
        'import { Toaster } from "@/components/ui/toast"; export default function Layout({ children }) { return <html><body>{children}<Toaster /></body></html>; }'
      );
      await fixture.write(
        "components/ui/toast.tsx",
        'import { Toast } from "@base-ui/react/toast"; export function Toaster() { return <Toast.Provider><Toast.Portal><Toast.Viewport /></Toast.Portal></Toast.Provider>; }'
      );

      const finding = await runRule(fixture.rootDir, toastProviderMountedRule);

      expect(finding.status).toBe("pass");
      expect(finding.evidence[0]?.message).toContain("@base-ui/react/toast");
    } finally {
      await fixture.cleanup();
    }
  });

  it("accepts direct Radix providers and terminates cyclic wrappers", async () => {
    const directFixture = await createRuleFixture({
      "@radix-ui/react-toast": "1.2.0",
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await directFixture.write(
        "app/layout.tsx",
        'import * as Toast from "@radix-ui/react-toast"; export default function Layout({ children }) { return <html><body><Toast.Provider>{children}<Toast.Viewport /></Toast.Provider></body></html>; }'
      );
      expect(
        (await runRule(directFixture.rootDir, toastProviderMountedRule)).status
      ).toBe("pass");
    } finally {
      await directFixture.cleanup();
    }

    const cyclicFixture = await createRuleFixture({
      next: "16.2.6",
      "radix-ui": "1.6.0",
      react: "19.2.4",
    });

    try {
      await cyclicFixture.write(
        "app/layout.tsx",
        'import { Toaster } from "../components/toaster"; export default function Layout() { return <html><body><Toaster /></body></html>; }'
      );
      await cyclicFixture.write(
        "components/toaster.tsx",
        'import { ToastLayer } from "./toast-layer"; export function Toaster() { return <ToastLayer />; } export const ToastRoot = () => null;'
      );
      await cyclicFixture.write(
        "components/toast-layer.tsx",
        'import { ToastRoot } from "./toaster"; export function ToastLayer() { return <ToastRoot />; }'
      );

      expect(
        (await runRule(cyclicFixture.rootDir, toastProviderMountedRule)).status
      ).toBe("fail");
    } finally {
      await cyclicFixture.cleanup();
    }
  });

  it("follows only the selected toast re-export", async () => {
    const fixture = await createRuleFixture({
      "@base-ui/react": "1.6.0",
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "shared/runtime.tsx",
        'import { Toast } from "@base-ui/react/toast"; export function RealToast() { return <Toast.Provider><Toast.Viewport /></Toast.Provider>; }'
      );
      await fixture.write(
        "shared/empty.tsx",
        "export function Empty() { return null; }"
      );
      await fixture.write(
        "shared/index.ts",
        'export { RealToast } from "./runtime"; export { Empty as Toaster } from "./empty";'
      );
      await fixture.write(
        "app/layout.tsx",
        'import { Toaster } from "../shared"; export default function Layout() { return <html><body><Toaster /></body></html>; }'
      );
      expect(
        (await runRule(fixture.rootDir, toastProviderMountedRule)).status
      ).toBe("fail");

      await fixture.write(
        "shared/index.ts",
        'export { RealToast as Toaster } from "./runtime";'
      );
      expect(
        (await runRule(fixture.rootDir, toastProviderMountedRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("follows a package re-export and only the selected local import", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
      sonner: "2.0.0",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        'import { Toaster } from "../shared"; export default function Layout() { return <html><body><Toaster /></body></html>; }'
      );
      await fixture.write(
        "shared/index.ts",
        'export { Toaster } from "sonner";'
      );
      expect(
        (await runRule(fixture.rootDir, toastProviderMountedRule)).status
      ).toBe("pass");

      await fixture.write(
        "shared/runtime.tsx",
        'import { Toaster } from "sonner"; export function RealToast() { return <Toaster />; }'
      );
      await fixture.write(
        "shared/empty.tsx",
        "export function Empty() { return null; }"
      );
      await fixture.write(
        "shared/index.ts",
        'export { RealToast } from "./runtime"; export { Empty } from "./empty";'
      );
      await fixture.write(
        "components/toaster.tsx",
        'import { Empty } from "../shared"; export function Toaster() { return <Empty />; }'
      );
      await fixture.write(
        "app/layout.tsx",
        'import { Toaster } from "../components/toaster"; export default function Layout() { return <html><body><Toaster /></body></html>; }'
      );
      expect(
        (await runRule(fixture.rootDir, toastProviderMountedRule)).status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("revisits a toast re-export reached again at a shallower depth", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
      sonner: "2.0.0",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        'import { Toaster } from "../barrel"; export default function Layout() { return <html><body><Toaster /></body></html>; }'
      );
      await fixture.write(
        "barrel/index.ts",
        'export * from "./long"; export * from "./shared";'
      );
      await fixture.write(
        "barrel/long.ts",
        'export { Toaster } from "./shared";'
      );
      await fixture.write(
        "barrel/shared.tsx",
        'export { Toaster } from "./runtime";'
      );
      await fixture.write(
        "barrel/runtime.tsx",
        'import { Toaster as Sonner } from "sonner"; export function Toaster() { return <Sonner />; }'
      );
      expect(
        (await runRule(fixture.rootDir, toastProviderMountedRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });
});
