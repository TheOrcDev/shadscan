import { describe, expect, it } from "vitest";
import {
  BASE_UI_COMPONENT_ENTRIES,
  baseUiLibrary,
} from "../src/component-library/base-ui";
import {
  COMPONENT_LIBRARIES,
  getPartRoles,
  getRoleParts,
  isRolePart,
  matchComponentModule,
} from "../src/component-library/matcher";
import {
  isShadcnUiModule,
  isShadcnUiSourceFile,
  shadcnLibrary,
} from "../src/component-library/shadcn";
import {
  type ComponentLibraryId,
  type LocalPartModule,
  SEMANTIC_ROLES,
} from "../src/component-library/types";
import { uiSdkLibrary } from "../src/component-library/ui-sdk";
import {
  getUiSdkComponent,
  getUiSdkComponentEntries,
} from "../src/ui-sdk/manifest";

const LEGACY_ESCAPE_PATTERN = /[.*+?^${}()|[\]\\]/g;

const LIBRARY_IDS: readonly ComponentLibraryId[] = [
  "base-ui",
  "shadcn",
  "ui-sdk",
];

/**
 * The matcher anatomy used before the component-library layer, kept
 * verbatim so the shadcn adapter can be checked against it.
 */
const legacyIsShadcnUiModule = (
  moduleName: string,
  uiAlias: string | undefined,
  moduleFile: string
): boolean => {
  const escaped = moduleFile.replaceAll(LEGACY_ESCAPE_PATTERN, "\\$&");
  if (new RegExp(`(?:^|/)ui/(?:components/)?${escaped}$`).test(moduleName)) {
    return true;
  }
  if (!uiAlias) {
    return false;
  }
  const normalizedAlias = uiAlias.endsWith("/")
    ? uiAlias.slice(0, -1)
    : uiAlias;
  return moduleName === `${normalizedAlias}/${moduleFile}`;
};

const legacyIsShadcnUiSourceFile = (
  filePath: string,
  moduleFile: string
): boolean => {
  const escaped = moduleFile.replaceAll(LEGACY_ESCAPE_PATTERN, "\\$&");
  return new RegExp(
    `(?:^|/)ui/(?:components/)?${escaped}\\.(?:tsx|jsx|ts|js)$`
  ).test(filePath);
};

const SHADCN_SPECIFIERS = [
  "@/components/ui/dialog",
  "@/components/ui/components/dialog",
  "~/ui/dialog",
  "ui/dialog",
  "./ui/dialog",
  "../ui/dialog",
  "@acme/ui/components/dialog",
  "@/components/ui/dialog.tsx",
  "@/components/ui/dialog/index",
  "@/components/ui/alert-dialog",
  "@/components/myui/dialog",
  "@/components/ui-kit/dialog",
  "@/components/dialog",
  "@/design/primitives/dialog",
  "@/design/primitives/dialog/",
  "@/design/primitives/forms/input",
  "@/design/primitives/",
  "@/components/ui/components",
  "@/components/ui/a.b",
  "@/components/ui/axb",
  "dialog",
  "@ui-sdk/react/dialog",
  "@base-ui/react/dialog",
  "",
];
const SHADCN_MODULE_FILES = [
  "dialog",
  "alert-dialog",
  "components",
  "forms/input",
  "a.b",
  "button",
];
const SHADCN_ALIASES = [
  undefined,
  "",
  "@/design/primitives",
  "@/design/primitives/",
  "@/components/ui",
];

describe("shadcn adapter", () => {
  it("matches exactly what the legacy anatomy matcher matched", () => {
    for (const specifier of SHADCN_SPECIFIERS) {
      for (const moduleFile of SHADCN_MODULE_FILES) {
        for (const uiAlias of SHADCN_ALIASES) {
          const expected = legacyIsShadcnUiModule(
            specifier,
            uiAlias,
            moduleFile
          );
          expect(
            isShadcnUiModule(specifier, uiAlias, moduleFile),
            `${specifier} / ${moduleFile} / ${uiAlias}`
          ).toBe(expected);
          expect(
            shadcnLibrary.matchesModule(specifier, moduleFile, { uiAlias })
          ).toBe(expected);
        }
      }
    }
  });

  it("finds module sources exactly as the legacy export scan did", () => {
    const filePaths = [
      "components/ui/dialog.tsx",
      "src/components/ui/dialog.jsx",
      "packages/ui/src/ui/components/dialog.ts",
      "ui/dialog.js",
      "components/ui/dialog.mdx",
      "components/ui/dialog.test.tsx",
      "components/ui/alert-dialog.tsx",
      "components/myui/dialog.tsx",
      "components/ui/axb.tsx",
      "components/ui/a.b.tsx",
    ];

    for (const filePath of filePaths) {
      for (const moduleFile of SHADCN_MODULE_FILES) {
        expect(isShadcnUiSourceFile(filePath, moduleFile)).toBe(
          legacyIsShadcnUiSourceFile(filePath, moduleFile)
        );
        expect(shadcnLibrary.isModuleSourceFile(filePath, moduleFile)).toBe(
          legacyIsShadcnUiSourceFile(filePath, moduleFile)
        );
      }
    }
    expect(isShadcnUiSourceFile("components/ui/dialog.tsx", "dialog")).toBe(
      true
    );
    expect(isShadcnUiSourceFile("components/ui/axb.tsx", "a.b")).toBe(false);
  });

  it("resolves the ui file a specifier names, by convention or alias", () => {
    expect(shadcnLibrary.resolveModule("@/components/ui/dialog")).toBe(
      "dialog"
    );
    expect(shadcnLibrary.resolveModule("@acme/ui/components/select")).toBe(
      "select"
    );
    expect(shadcnLibrary.resolveModule("@/design/primitives/dialog")).toBe(
      null
    );
    expect(
      shadcnLibrary.resolveModule("@/design/primitives/dialog", {
        uiAlias: "@/design/primitives/",
      })
    ).toBe("dialog");
    expect(
      shadcnLibrary.resolveModule("@/design/primitives/forms/input", {
        uiAlias: "@/design/primitives",
      })
    ).toBe("forms/input");
    expect(
      shadcnLibrary.resolveModule("@/design/primitives/", {
        uiAlias: "@/design/primitives",
      })
    ).toBe(null);
    expect(
      shadcnLibrary.resolveModule("@/design/primitivesx/dialog", {
        uiAlias: "@/design/primitives",
      })
    ).toBe(null);
    expect(shadcnLibrary.resolveModule("@/components/ui-kit/dialog")).toBe(
      null
    );
    expect(shadcnLibrary.resolveModule("@/components/ui/")).toBe(null);
    expect(shadcnLibrary.resolveModule("@radix-ui/react-dialog")).toBe(null);
  });

  it("resolves only modules its own matcher accepts", () => {
    for (const specifier of SHADCN_SPECIFIERS) {
      for (const uiAlias of SHADCN_ALIASES) {
        const module = shadcnLibrary.resolveModule(specifier, { uiAlias });
        if (module !== null) {
          expect(isShadcnUiModule(specifier, uiAlias, module)).toBe(true);
        }
      }
    }
  });

  it("maps roles to shadcn ui files and part names", () => {
    expect(getRoleParts("shadcn", "dialog-title")).toEqual([
      { module: "dialog", name: "DialogTitle" },
    ]);
    expect(getRoleParts("shadcn", "field-error")).toEqual([
      { module: "field", name: "FieldError" },
      { module: "form", name: "FormMessage" },
    ]);
    expect(getRoleParts("shadcn", "toast-region")).toEqual([
      { module: "sonner", name: "Toaster" },
      { module: "toaster", name: "Toaster" },
    ]);
    expect(getRoleParts("shadcn", "menu-item")?.[0]).toEqual({
      module: "dropdown-menu",
      name: "DropdownMenuItem",
    });
    expect(shadcnLibrary.modulePartNames("dialog")).toBeNull();
  });

  it("checks role parts through the ui alias", () => {
    const context = { uiAlias: "@/design/primitives" };

    expect(
      isRolePart({
        context,
        library: "shadcn",
        name: "DialogTitle",
        role: "dialog-title",
        specifier: "@/design/primitives/dialog",
      })
    ).toBe(true);
    expect(
      isRolePart({
        library: "shadcn",
        name: "DialogTitle",
        role: "dialog-title",
        specifier: "@/design/primitives/dialog",
      })
    ).toBe(false);
    expect(
      isRolePart({
        context,
        library: "shadcn",
        name: "FormMessage",
        role: "field-error",
        specifier: "@/components/ui/form",
      })
    ).toBe(true);
    expect(
      isRolePart({
        library: "shadcn",
        name: "DialogTitle",
        role: "dialog-title",
        specifier: "@/components/ui/alert-dialog",
      })
    ).toBe(false);
  });
});

describe("Base UI adapter", () => {
  it("matches component entries of @base-ui/react", () => {
    for (const entry of [
      "@base-ui/react/dialog",
      "@base-ui/react/alert-dialog",
      "@base-ui/react/drawer",
      "@base-ui/react/field",
      "@base-ui/react/button",
      "@base-ui/react/toast",
    ]) {
      expect(baseUiLibrary.resolveModule(entry)).toBe(entry);
      expect(baseUiLibrary.matchesModule(entry, entry)).toBe(true);
    }
  });

  it("rejects utilities, internals, the barrel and lookalikes", () => {
    for (const specifier of [
      "@base-ui/react",
      "@base-ui/react/",
      "@base-ui/react/merge-props",
      "@base-ui/react/use-render",
      "@base-ui/react/types",
      "@base-ui/react/csp-provider",
      "@base-ui/react/internals/composite",
      "@base-ui/react/dialog/index",
      "@base-ui/react/Dialog",
      "@base-ui/react/textarea",
      "@base-ui/react/command",
      "@base-ui-components/react/dialog",
      "@base-ui/reactx/dialog",
      "base-ui/react/dialog",
      "@/components/ui/dialog",
      "@ui-sdk/react/dialog",
    ]) {
      expect(baseUiLibrary.resolveModule(specifier), specifier).toBeNull();
    }
    expect(
      baseUiLibrary.matchesModule(
        "@base-ui/react/menu",
        "@base-ui/react/dialog"
      )
    ).toBe(false);
  });

  it("maps roles to namespace members, and says which it lacks", () => {
    expect(getRoleParts("base-ui", "dialog-title")).toEqual([
      { module: "@base-ui/react/dialog", name: "Dialog.Title" },
    ]);
    expect(getRoleParts("base-ui", "toast-region")).toEqual([
      { module: "@base-ui/react/toast", name: "Toast.Viewport" },
    ]);
    expect(getRoleParts("base-ui", "button")).toEqual([
      { module: "@base-ui/react/button", name: "Button" },
    ]);
    expect(getRoleParts("base-ui", "command")).toBeNull();
    expect(getRoleParts("base-ui", "textarea")).toBeNull();
    expect(baseUiLibrary.modulePartNames("@base-ui/react/dialog")).toBeNull();
    expect(baseUiLibrary.isModuleSourceFile("dialog.tsx", "dialog")).toBe(
      false
    );
  });

  it("names only component entries in its role table", () => {
    for (const role of SEMANTIC_ROLES) {
      for (const part of getRoleParts("base-ui", role) ?? []) {
        expect(BASE_UI_COMPONENT_ENTRIES.has(part.module), part.module).toBe(
          true
        );
      }
    }
  });
});

describe("UI SDK adapter", () => {
  it("matches every component entry in the manifest", () => {
    const entries = getUiSdkComponentEntries();
    expect(entries).toHaveLength(55);
    for (const entry of entries) {
      expect(uiSdkLibrary.resolveModule(entry)).toBe(entry);
    }
    expect(uiSdkLibrary.resolveModule("@ui-sdk/react/menubar")).toBe(
      "@ui-sdk/react/menubar"
    );
  });

  it("rejects non-component entries, unknown entries and lookalikes", () => {
    for (const specifier of [
      "@ui-sdk/react/primitive",
      "@ui-sdk/react/agent",
      "@ui-sdk/react/shortcuts",
      "@ui-sdk/react/preferences/x",
      "@ui-sdk/react/sheet",
      "@ui-sdk/react/dropdown-menu",
      "@ui-sdk/react",
      "@ui-sdk/react/",
      "@ui-sdk/react/Dialog",
      "@ui-sdk/react/dialog/index",
      "@ui-sdk/react-dialog",
      "@ui-sdk/reactx/dialog",
      "@ui-sdk/core",
      "@ui-sdk/core/dialog",
      "ui-sdk/react/dialog",
      "@acme/ui-sdk/react/dialog",
      "@/components/ui/dialog",
      "@base-ui/react/dialog",
      "constructor",
      "toString",
    ]) {
      expect(uiSdkLibrary.resolveModule(specifier), specifier).toBeNull();
    }
  });

  it("reads part names by entry from the manifest", () => {
    expect(uiSdkLibrary.modulePartNames("@ui-sdk/react/menubar")).toEqual([
      "Menubar",
    ]);
    expect(uiSdkLibrary.modulePartNames("@ui-sdk/react/date-picker")).toContain(
      "CalendarDay"
    );
    expect(uiSdkLibrary.modulePartNames("@ui-sdk/react/primitive")).toBeNull();
    expect(uiSdkLibrary.modulePartNames("@ui-sdk/react/nope")).toBeNull();
  });

  it("maps every role to a part its entry exports", () => {
    for (const role of SEMANTIC_ROLES) {
      const parts = getRoleParts("ui-sdk", role);
      expect(parts, role).not.toBeNull();
      for (const part of parts ?? []) {
        expect(
          getUiSdkComponent(part.module)?.parts,
          `${role}: ${part.module} ${part.name}`
        ).toContain(part.name);
      }
    }
  });

  it("looks role parts up by entry, not by name", () => {
    expect(
      isRolePart({
        library: "ui-sdk",
        name: "MenuItem",
        role: "menu-item",
        specifier: "@ui-sdk/react/menu",
      })
    ).toBe(true);
    expect(
      isRolePart({
        library: "ui-sdk",
        name: "MenuItem",
        role: "menu-item",
        specifier: "@ui-sdk/react/menubar",
      })
    ).toBe(false);
    expect(
      isRolePart({
        library: "ui-sdk",
        name: "DialogTitle",
        role: "dialog-title",
        specifier: "@ui-sdk/react/alert-dialog",
      })
    ).toBe(false);
    expect(
      getPartRoles("ui-sdk", {
        module: "@ui-sdk/react/toast",
        name: "ToastRegion",
      })
    ).toEqual(["toast-region"]);
    expect(
      getPartRoles("ui-sdk", {
        module: "@ui-sdk/react/dialog",
        name: "DialogContent",
      })
    ).toEqual([]);
  });
});

describe("module matcher", () => {
  it("defines every role in every library", () => {
    for (const id of LIBRARY_IDS) {
      const library = COMPONENT_LIBRARIES[id];
      expect(library.id).toBe(id);
      expect(Object.keys(library.roles).sort()).toEqual(
        [...SEMANTIC_ROLES].sort()
      );
      for (const role of SEMANTIC_ROLES) {
        const parts = library.roles[role];
        expect(parts === null || parts.length > 0).toBe(true);
        for (const part of parts ?? []) {
          expect(getPartRoles(id, part)).toContain(role);
          expect(library.resolveModule(part.module) ?? part.module).toBe(
            part.module
          );
        }
      }
    }
  });

  it("routes each specifier to one library", () => {
    expect(matchComponentModule("@ui-sdk/react/dialog")).toEqual({
      library: "ui-sdk",
      localModule: null,
      module: "@ui-sdk/react/dialog",
    });
    expect(matchComponentModule("@base-ui/react/dialog")).toEqual({
      library: "base-ui",
      localModule: null,
      module: "@base-ui/react/dialog",
    });
    expect(matchComponentModule("@/components/ui/dialog")).toEqual({
      library: "shadcn",
      localModule: null,
      module: "dialog",
    });
    expect(
      matchComponentModule("@/design/primitives/dialog", {
        uiAlias: "@/design/primitives",
      })
    ).toEqual({ library: "shadcn", localModule: null, module: "dialog" });
    expect(matchComponentModule("@ui-sdk/react/primitive")).toBeNull();
    expect(matchComponentModule("@base-ui/react/merge-props")).toBeNull();
    expect(matchComponentModule("@radix-ui/react-dialog")).toBeNull();
    expect(matchComponentModule("react")).toBeNull();
  });

  it("asks the local part module resolver before the shadcn convention", () => {
    const localModule: LocalPartModule = {
      filePath: "components/ui/dialog.tsx",
      library: "ui-sdk",
      parts: new Map([
        ["AppDialog", { module: "@ui-sdk/react/dialog", name: "Dialog" }],
      ]),
    };
    const calls: [string, string][] = [];
    const localPartModules = (specifier: string, importerPath: string) => {
      calls.push([specifier, importerPath]);
      return specifier === "@/components/ui/dialog" ? localModule : null;
    };

    expect(
      matchComponentModule("@/components/ui/dialog", {
        importerPath: "app/page.tsx",
        localPartModules,
      })
    ).toEqual({
      library: "ui-sdk",
      localModule,
      module: "components/ui/dialog.tsx",
    });
    expect(
      matchComponentModule("@/components/ui/select", {
        importerPath: "app/page.tsx",
        localPartModules,
      })?.library
    ).toBe("shadcn");
    expect(
      matchComponentModule("@ui-sdk/react/dialog", {
        importerPath: "app/page.tsx",
        localPartModules,
      })?.library
    ).toBe("ui-sdk");
    expect(calls).toEqual([
      ["@/components/ui/dialog", "app/page.tsx"],
      ["@/components/ui/select", "app/page.tsx"],
    ]);

    // Without an importer the resolver can't resolve relative specifiers,
    // so it isn't consulted.
    expect(
      matchComponentModule("@/components/ui/dialog", { localPartModules })
        ?.library
    ).toBe("shadcn");
    expect(calls).toHaveLength(2);
  });

  it("reports the roles each library lacks", () => {
    const missing = Object.fromEntries(
      LIBRARY_IDS.map((id) => [
        id,
        SEMANTIC_ROLES.filter((role) => getRoleParts(id, role) === null),
      ])
    );

    expect(missing).toEqual({
      "base-ui": ["command", "textarea"],
      shadcn: [],
      "ui-sdk": [],
    });
  });
});
