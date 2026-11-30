import { describe, expect, it } from "vitest";
import { mobileNavPresentRule } from "../src/rules/mobile-nav-present";
import { createRuleFixture, runRule } from "./rule-fixture";

const NAV_LINKS = `
  const links = [{ href: "/", label: "Home" }, { href: "/docs", label: "Docs" }];

  export function NavLinks() {
    return <nav aria-label="Main">{links.map((link) => <a href={link.href} key={link.href}>{link.label}</a>)}</nav>;
  }

  export function Footer() {
    return <footer>Footer</footer>;
  }
`;

describe("mobile-nav-present panel composition", () => {
  it("passes when a nav component is rendered inside a responsive Sheet in another file", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write("components/nav-links.tsx", NAV_LINKS);
      await fixture.write(
        "components/mobile-menu.tsx",
        `
          import { NavLinks } from "./nav-links";

          export function MobileMenu() {
            return (
              <Sheet>
                <SheetTrigger className="md:hidden"><Menu /></SheetTrigger>
                <SheetContent side="left"><NavLinks /></SheetContent>
              </Sheet>
            );
          }
        `
      );

      const finding = await runRule(fixture.rootDir, mobileNavPresentRule);
      expect(finding.status).toBe("pass");
      expect(finding.evidence[0]?.filePath).toBe("components/mobile-menu.tsx");
    } finally {
      await fixture.cleanup();
    }
  });

  it("follows default, aliased, and renamed exports into Sheet and Drawer panels", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "components/nav-links.tsx",
        `
          export default function NavLinks() {
            return <nav><a href="/">Home</a></nav>;
          }
        `
      );
      await fixture.write(
        "components/mobile-menu.tsx",
        `
          import PrimaryNav from "@/components/nav-links";

          export const MobileMenu = () => (
            <Sheet>
              <SheetTrigger aria-label="Open menu" className="lg:hidden"><Menu /></SheetTrigger>
              <SheetContent><PrimaryNav /></SheetContent>
            </Sheet>
          );
        `
      );
      expect(
        (await runRule(fixture.rootDir, mobileNavPresentRule)).status
      ).toBe("pass");

      await fixture.write(
        "components/mobile-menu.tsx",
        "export const value = 1;"
      );
      await fixture.write(
        "components/nav-links.tsx",
        `
          const NavLinks = () => <nav><a href="/">Home</a></nav>;
          export { NavLinks as MainNav };
        `
      );
      await fixture.write(
        "components/mobile-drawer.tsx",
        `
          import { MainNav as Links } from "@/components/nav-links";

          export function MobileDrawer() {
            return (
              <Drawer>
                <DrawerTrigger className="sm:hidden">Menu</DrawerTrigger>
                <DrawerContent><Links /></DrawerContent>
              </Drawer>
            );
          }
        `
      );
      expect(
        (await runRule(fixture.rootDir, mobileNavPresentRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("passes when the panel and the nav component share one file", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "components/header.tsx",
        `
          function NavLinks() {
            return <nav><a href="/">Home</a></nav>;
          }

          export function Header() {
            return (
              <header>
                <div className="hidden md:block"><NavLinks /></div>
                <Sheet>
                  <SheetTrigger className="md:hidden">Menu</SheetTrigger>
                  <SheetContent><NavLinks /></SheetContent>
                </Sheet>
              </header>
            );
          }
        `
      );
      expect(
        (await runRule(fixture.rootDir, mobileNavPresentRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("fails when the panel does not render the navigation component", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write("components/nav-links.tsx", NAV_LINKS);
      await fixture.write(
        "components/mobile-menu.tsx",
        `
          import { Footer, NavLinks } from "./nav-links";

          export function MobileMenu() {
            return (
              <>
                <NavLinks />
                <Sheet>
                  <SheetTrigger className="md:hidden"><Menu /></SheetTrigger>
                  <SheetContent side="left"><Footer /></SheetContent>
                </Sheet>
              </>
            );
          }
        `
      );
      expect(
        (await runRule(fixture.rootDir, mobileNavPresentRule)).status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("fails when the panel scope has no responsive trigger", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write("components/nav-links.tsx", NAV_LINKS);
      await fixture.write(
        "components/mobile-menu.tsx",
        `
          import { NavLinks } from "./nav-links";

          export function MobileMenu() {
            return (
              <Sheet>
                <SheetContent side="left"><NavLinks /></SheetContent>
              </Sheet>
            );
          }

          export function UnrelatedTrigger() {
            return <SheetTrigger className="md:hidden"><Menu /></SheetTrigger>;
          }
        `
      );
      expect(
        (await runRule(fixture.rootDir, mobileNavPresentRule)).status
      ).toBe("fail");

      await fixture.write(
        "components/mobile-menu.tsx",
        `
          import { NavLinks } from "./nav-links";

          export function MobileMenu() {
            return (
              <Sheet>
                <SheetTrigger><Menu /></SheetTrigger>
                <SheetContent side="left"><NavLinks /></SheetContent>
              </Sheet>
            );
          }
        `
      );
      expect(
        (await runRule(fixture.rootDir, mobileNavPresentRule)).status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });
});
