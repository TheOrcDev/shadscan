import path from "node:path";
import { describe, expect, it } from "vitest";
import { runAudit } from "../src/audit";
import { highConfidenceRules } from "../src/rules/high-confidence";
import { themeProviderMountedInShellRule } from "../src/rules/theme-provider-mounted-in-shell";
import { toastProviderMountedRule } from "../src/rules/toast-provider-mounted";
import { createRuleFixture, runRule } from "./rule-fixture";

const SHELL_RULES = [
  themeProviderMountedInShellRule,
  toastProviderMountedRule,
  ...highConfidenceRules.filter((rule) => rule.id === "toast-provider-present"),
];
const NEXT_DEPENDENCIES = {
  next: "16.2.6",
  "next-themes": "0.4.6",
  react: "19.2.4",
  sonner: "2.0.0",
};
const ALIAS_TSCONFIG = `${JSON.stringify(
  { compilerOptions: { baseUrl: ".", paths: { "@/*": ["./*"] } } },
  null,
  2
)}\n`;
const PROVIDERS_LAYOUT = `
  import { Providers } from "@/components/providers";
  export default function RootLayout({ children }: { children: React.ReactNode }) {
    return <html lang="en"><body><Providers>{children}</Providers></body></html>;
  }
`;

const VITE_ROUTER_DEPENDENCIES = {
  react: "19.2.4",
  "react-dom": "19.2.4",
  "react-router-dom": "7.0.0",
  sonner: "2.0.0",
  vite: "7.0.0",
};

const writeRoutePages = async (
  fixture: Awaited<ReturnType<typeof createRuleFixture>>
): Promise<void> => {
  await fixture.write(
    "src/pages/home.tsx",
    "export function Home() { return <main>Home</main>; }"
  );
  await fixture.write(
    "src/pages/settings.tsx",
    `
      import { ThemeProvider } from "next-themes";
      import { Toaster } from "sonner";
      export function Settings() { return <ThemeProvider forcedTheme="dark"><Toaster /></ThemeProvider>; }
    `
  );
};

const getStatuses = async (
  rootDir: string
): Promise<Record<string, string | undefined>> => {
  const report = await runAudit(rootDir, { rules: SHELL_RULES });
  return Object.fromEntries(
    report.findings.map((finding) => [finding.id, finding.status])
  );
};

describe("shell provider wrappers", () => {
  it("credits a ThemeProvider and Toaster mounted through a Providers wrapper", async () => {
    const fixture = await createRuleFixture(NEXT_DEPENDENCIES);

    try {
      await fixture.write("tsconfig.json", ALIAS_TSCONFIG);
      await fixture.write("app/layout.tsx", PROVIDERS_LAYOUT);
      await fixture.write(
        "components/providers.tsx",
        `
          "use client";
          import { ThemeProvider } from "next-themes";
          import { Toaster } from "sonner";
          export function Providers({ children }: { children: React.ReactNode }) {
            return <ThemeProvider attribute="class">{children}<Toaster /></ThemeProvider>;
          }
        `
      );

      expect(await getStatuses(fixture.rootDir)).toEqual({
        "theme-provider-mounted-in-shell": "pass",
        "toast-provider-mounted": "pass",
        "toast-provider-present": "pass",
      });

      const theme = await runRule(
        fixture.rootDir,
        themeProviderMountedInShellRule
      );
      const toast = await runRule(fixture.rootDir, toastProviderMountedRule);
      expect(theme.evidence[0]?.filePath).toBe(
        path.join("components", "providers.tsx")
      );
      expect(toast.evidence[0]?.filePath).toBe(
        path.join("components", "providers.tsx")
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it("follows nested wrappers through shadcn-style toaster components", async () => {
    const fixture = await createRuleFixture(NEXT_DEPENDENCIES);

    try {
      await fixture.write("tsconfig.json", ALIAS_TSCONFIG);
      await fixture.write("app/layout.tsx", PROVIDERS_LAYOUT);
      await fixture.write(
        "components/providers.tsx",
        `
          import { AppProviders } from "./app-providers";
          export function Providers({ children }) { return <AppProviders>{children}</AppProviders>; }
        `
      );
      await fixture.write(
        "components/app-providers.tsx",
        `
          import { ThemeProvider } from "@/components/theme-provider";
          import { Toaster } from "@/components/ui/sonner";
          export function AppProviders({ children }) {
            return <ThemeProvider>{children}<Toaster /></ThemeProvider>;
          }
        `
      );
      await fixture.write(
        "components/theme-provider.tsx",
        `
          import { ThemeProvider as NextThemesProvider } from "next-themes";
          export function ThemeProvider({ children }) { return <NextThemesProvider attribute="class">{children}</NextThemesProvider>; }
        `
      );
      await fixture.write(
        "components/ui/sonner.tsx",
        `
          import { Toaster as Sonner } from "sonner";
          export function Toaster(props) { return <Sonner {...props} />; }
        `
      );

      expect(await getStatuses(fixture.rootDir)).toEqual({
        "theme-provider-mounted-in-shell": "pass",
        "toast-provider-mounted": "pass",
        "toast-provider-present": "pass",
      });
    } finally {
      await fixture.cleanup();
    }
  });

  it("does not credit wrappers that are imported but never rendered", async () => {
    const fixture = await createRuleFixture(NEXT_DEPENDENCIES);

    try {
      await fixture.write("tsconfig.json", ALIAS_TSCONFIG);
      await fixture.write(
        "app/layout.tsx",
        `
          import { Providers } from "@/components/providers";
          export const unused = Providers;
          export default function RootLayout({ children }) {
            return <html lang="en"><body>{children}</body></html>;
          }
        `
      );
      await fixture.write(
        "components/providers.tsx",
        `
          import { ThemeProvider } from "next-themes";
          import { Toaster } from "sonner";
          export function Providers({ children }) {
            return <ThemeProvider attribute="class">{children}<Toaster /></ThemeProvider>;
          }
        `
      );

      expect(await getStatuses(fixture.rootDir)).toEqual({
        "theme-provider-mounted-in-shell": "fail",
        "toast-provider-mounted": "fail",
        "toast-provider-present": "fail",
      });
    } finally {
      await fixture.cleanup();
    }
  });

  it("stops following wrappers after the local import depth budget", async () => {
    const fixture = await createRuleFixture(NEXT_DEPENDENCIES);

    try {
      await fixture.write("app/layout.tsx", PROVIDERS_LAYOUT);
      await fixture.write("tsconfig.json", ALIAS_TSCONFIG);
      await fixture.write(
        "components/providers.tsx",
        'import { LayerOne } from "./layer-one"; export function Providers({ children }) { return <LayerOne>{children}</LayerOne>; }'
      );
      await fixture.write(
        "components/layer-one.tsx",
        'import { LayerTwo } from "./layer-two"; export function LayerOne({ children }) { return <LayerTwo>{children}</LayerTwo>; }'
      );
      await fixture.write(
        "components/layer-two.tsx",
        'import { LayerThree } from "./layer-three"; export function LayerTwo({ children }) { return <LayerThree>{children}</LayerThree>; }'
      );
      await fixture.write(
        "components/layer-three.tsx",
        `
          import { ThemeProvider } from "next-themes";
          import { Toaster } from "sonner";
          export function LayerThree({ children }) {
            return <ThemeProvider attribute="class">{children}<Toaster /></ThemeProvider>;
          }
        `
      );

      expect(await getStatuses(fixture.rootDir)).toEqual({
        "theme-provider-mounted-in-shell": "fail",
        "toast-provider-mounted": "fail",
        "toast-provider-present": "fail",
      });
    } finally {
      await fixture.cleanup();
    }
  });

  it("terminates on cyclic wrapper imports", async () => {
    const fixture = await createRuleFixture(NEXT_DEPENDENCIES);

    try {
      await fixture.write("app/layout.tsx", PROVIDERS_LAYOUT);
      await fixture.write("tsconfig.json", ALIAS_TSCONFIG);
      await fixture.write(
        "components/providers.tsx",
        'import { Shell } from "./shell"; export function Providers({ children }) { return <Shell>{children}</Shell>; }'
      );
      await fixture.write(
        "components/shell.tsx",
        'import { Providers } from "./providers"; export function Shell({ children }) { return <Providers>{children}</Providers>; }'
      );

      expect(await getStatuses(fixture.rootDir)).toEqual({
        "theme-provider-mounted-in-shell": "fail",
        "toast-provider-mounted": "fail",
        "toast-provider-present": "fail",
      });
    } finally {
      await fixture.cleanup();
    }
  });

  it("follows the Vite entry into the providers it renders", async () => {
    const fixture = await createRuleFixture({
      react: "19.2.4",
      "react-dom": "19.2.4",
      sonner: "2.0.0",
      vite: "7.0.0",
    });

    try {
      await fixture.write(
        "src/main.tsx",
        `
          import { createRoot } from "react-dom/client";
          import { AppProviders } from "./providers";
          createRoot(document.getElementById("root")).render(<AppProviders />);
        `
      );
      await fixture.write(
        "src/providers.tsx",
        `
          import { ThemeProvider } from "./theme-provider";
          import { Toaster } from "sonner";
          export function AppProviders() { return <ThemeProvider><Toaster /></ThemeProvider>; }
        `
      );
      await fixture.write(
        "src/theme-provider.tsx",
        "export function ThemeProvider({ children }) { return children; }"
      );

      expect(await getStatuses(fixture.rootDir)).toEqual({
        "theme-provider-mounted-in-shell": "pass",
        "toast-provider-mounted": "pass",
        "toast-provider-present": "pass",
      });
    } finally {
      await fixture.cleanup();
    }
  });

  it("does not treat route elements as part of the shell", async () => {
    const fixture = await createRuleFixture(VITE_ROUTER_DEPENDENCIES);

    try {
      await fixture.write(
        "src/main.tsx",
        `
          import { createRoot } from "react-dom/client";
          import App from "./App";
          createRoot(document.getElementById("root")).render(<App />);
        `
      );
      await fixture.write(
        "src/App.tsx",
        `
          import { Route, Routes } from "react-router-dom";
          import { Home } from "./pages/home";
          import { Settings } from "./pages/settings";
          export default function App() {
            return <Routes><Route path="/" element={<Home />} /><Route path="/settings" element={<Settings />} /></Routes>;
          }
        `
      );
      await writeRoutePages(fixture);

      expect(await getStatuses(fixture.rootDir)).toEqual({
        "theme-provider-mounted-in-shell": "fail",
        "toast-provider-mounted": "fail",
        "toast-provider-present": "fail",
      });
    } finally {
      await fixture.cleanup();
    }
  });

  it("does not treat createBrowserRouter route objects as part of the shell", async () => {
    const fixture = await createRuleFixture(VITE_ROUTER_DEPENDENCIES);

    try {
      await fixture.write(
        "src/main.tsx",
        `
          import { createRoot } from "react-dom/client";
          import { createBrowserRouter, RouterProvider } from "react-router-dom";
          import { Home } from "./pages/home";
          import { Settings } from "./pages/settings";
          const router = createBrowserRouter([
            { path: "/", element: <Home /> },
            { path: "/settings", element: <Settings /> },
          ]);
          createRoot(document.getElementById("root")).render(<RouterProvider router={router} />);
        `
      );
      await writeRoutePages(fixture);

      expect(await getStatuses(fixture.rootDir)).toEqual({
        "theme-provider-mounted-in-shell": "fail",
        "toast-provider-mounted": "fail",
        "toast-provider-present": "fail",
      });
    } finally {
      await fixture.cleanup();
    }
  });
});
