import type {
  CallExpression,
  Expression,
  JsxAttribute,
  JsxElement,
  JsxOpeningLikeElement,
  JsxSelfClosingElement,
  JsxSpreadAttribute,
  Node,
  ObjectLiteralExpression,
} from "typescript";
import type { LocalPartModuleResolver } from "../../component-library/types";

/**
 * The UI SDK project index (plan item I4): one read of a project's source
 * that every UI SDK rule shares.
 *
 * Conventions for every record:
 * - `file` is project-relative and POSIX (`src/app.tsx`); no absolute path
 *   is ever stored.
 * - `line` and `column` are 1-based and point at the start of the node.
 * - Arrays are sorted by file, line and column (or by name), so the order
 *   never depends on file-system or `Map` iteration order.
 * - TypeScript AST handles live under an `ast` key. They are for rules in
 *   the same process only, and `serializeUiSdkIndex` drops them.
 */
interface UiSdkLocation {
  readonly column: number;
  readonly file: string;
  readonly line: number;
}

/** A static JSX value, as `getJsxAttributeValue` reads it. */
type UiSdkStaticValue = boolean | null | number | string | undefined;

/** What kind of expression a dynamic value is, for rules that branch on it. */
type UiSdkExpressionKind =
  | "array"
  | "call"
  | "conditional"
  | "element"
  | "function"
  | "identifier"
  | "logical"
  | "member"
  | "object"
  | "other"
  | "template";

/**
 * A development-only guard around a statement.
 * - `development`: only runs in development (`import.meta.env.DEV`,
 *   `process.env.NODE_ENV !== "production"`, `import.meta.hot`, …).
 * - `condition`: guarded by some other condition, which can't be classified.
 * - `none`: runs unconditionally.
 */
type UiSdkGuard =
  | { readonly condition: string; readonly kind: "condition" }
  | { readonly condition: string; readonly kind: "development" }
  | { readonly kind: "none" };

// ---------------------------------------------------------------------------
// Imports

type UiSdkImportKind =
  | "default"
  | "dynamic"
  | "export-all"
  | "export-named"
  | "named"
  | "namespace"
  | "side-effect";

/**
 * One `@ui-sdk/*` import or re-export. Every `@ui-sdk/` specifier is
 * recorded, public or not, so the foundation rules can flag a package root
 * or an internal path.
 */
interface UiSdkImport extends UiSdkLocation {
  /** Whether the manifest lists the specifier as a component entry. */
  readonly componentEntry: boolean;
  /**
   * The imported or re-exported name (`DialogTitle`, `default`). `null` for
   * namespace, side-effect, `export *` and dynamic imports.
   */
  readonly exportName: string | null;
  /** Set for dynamic `import()` only; `null` for static imports. */
  readonly guard: UiSdkGuard | null;
  readonly kind: UiSdkImportKind;
  /** The local binding, or the exported alias of a re-export. */
  readonly localName: string | null;
  /** `@ui-sdk/react`, `@ui-sdk/core`, `@ui-sdk/vue`, … */
  readonly packageName: string;
  /** Whether the manifest lists it as a public `@ui-sdk/react` or core entry. */
  readonly publicEntry: boolean;
  readonly specifier: string;
  readonly typeOnly: boolean;
}

// ---------------------------------------------------------------------------
// Part instances

/**
 * Which part an element is.
 * - A shipped part has `entry` (`@ui-sdk/react/dialog`) and its export name
 *   as `part` (`DialogTitle`). Look parts up by entry: `date-picker`
 *   re-exports the Calendar parts and `menubar` uses the Menu parts.
 * - A `createParts` output has `partsMap` (the map's id) and its generated
 *   name as `part` (`Root`, `Star`).
 */
interface UiSdkPartRef {
  readonly entry: string | null;
  readonly part: string;
  readonly partsMap: string | null;
}

/** How a JSX tag was traced to its part. */
type UiSdkPartResolution =
  | "alias"
  | "entry-import"
  | "entry-namespace"
  | "local-module"
  | "local-namespace"
  | "same-file";

type UiSdkAttributeValue =
  | { readonly expression: UiSdkExpressionKind; readonly kind: "dynamic" }
  | { readonly kind: "static"; readonly value: UiSdkStaticValue };

interface UiSdkAttribute {
  readonly ast: { readonly attribute: JsxAttribute };
  readonly name: string;
  /** Index among the element's attributes and spreads, in source order. */
  readonly position: number;
  readonly value: UiSdkAttributeValue;
}

/**
 * A `{...spread}` on an element. `keys` lists the keys of object literals
 * the spread can produce (`{...(hide ? { "data-agent-hidden": "" } : {})}`),
 * or `null` when they can't be read (`{...props}`), which also records an
 * `unresolvable-spread` boundary.
 */
interface UiSdkSpread {
  readonly ast: { readonly spread: JsxSpreadAttribute };
  /** Whether the spread only applies under a condition. */
  readonly conditional: boolean;
  readonly keys: readonly string[] | null;
  readonly position: number;
}

/** The `render` prop of a part instance. */
type UiSdkRenderProp =
  | { readonly kind: "absent" }
  | { readonly kind: "element"; readonly tagName: string }
  | { readonly kind: "function" }
  | { readonly kind: "other" };

interface UiSdkAncestor extends UiSdkPartRef {
  readonly id: string;
}

/** Element attributes shared by part instances and native controls. */
interface UiSdkElementFacts {
  /** `data-agent-*` names written on enclosing JSX elements, sorted. */
  readonly ancestorMarks: readonly string[];
  readonly attributes: readonly UiSdkAttribute[];
  readonly spreads: readonly UiSdkSpread[];
  readonly tagName: string;
}

interface UiSdkPartInstance
  extends UiSdkElementFacts,
    UiSdkLocation,
    UiSdkPartRef {
  /** Nearest first: the UI SDK part instances that enclose this one. */
  readonly ancestors: readonly UiSdkAncestor[];
  readonly ast: {
    readonly element: JsxElement | JsxSelfClosingElement;
    readonly opening: JsxOpeningLikeElement;
  };
  /** Whether `children` is a function of state, as a child or a prop. */
  readonly childrenFunction: boolean;
  /** `file:line:column`, unique within the index. */
  readonly id: string;
  readonly render: UiSdkRenderProp;
  readonly resolution: UiSdkPartResolution;
}

// ---------------------------------------------------------------------------
// Primitives

type UiSdkStaticList =
  | { readonly kind: "absent" }
  | { readonly kind: "dynamic" }
  | { readonly kind: "static"; readonly values: readonly string[] };

type UiSdkStaticString =
  | { readonly kind: "absent" }
  | { readonly kind: "dynamic" }
  | { readonly kind: "static"; readonly value: string };

/**
 * A slot field such as `role`, `focus`, `press` or `keys`.
 * - `none` is the `{ none: "why" }` form;
 * - `list` is a static string array (`keys: ["ArrowLeft", "ArrowRight"]`);
 * - `static` is a literal (`role: "option"`, `focus: "roving"`).
 */
type UiSdkSlotField =
  | { readonly kind: "absent" }
  | { readonly kind: "dynamic" }
  | { readonly kind: "function" }
  | { readonly kind: "list"; readonly values: readonly string[] }
  | { readonly kind: "none"; readonly reason: string | null }
  | { readonly kind: "static"; readonly value: UiSdkStaticValue };

interface UiSdkSlot {
  readonly ast: {
    readonly attrs: Node | null;
    readonly bind: Node | null;
    readonly connect: Node | null;
    /** The object literal passed to `slot(...)`, or null when unreadable. */
    readonly definition: ObjectLiteralExpression | null;
    readonly on: Node | null;
    readonly present: Node | null;
    readonly state: Node | null;
    readonly value: Node;
  };
  /** Every key written in the slot definition, in source order. */
  readonly fields: readonly string[];
  readonly focus: UiSdkSlotField;
  readonly keys: UiSdkSlotField;
  readonly line: number;
  readonly name: string;
  /** Event names in `on`, in source order; `null` when `on` is unreadable. */
  readonly on: readonly string[] | null;
  readonly onKeydown: boolean;
  readonly press: UiSdkSlotField;
  /** Whether the definition is a readable `slot({...})` object literal. */
  readonly resolved: boolean;
  readonly role: UiSdkSlotField;
  readonly roles: UiSdkStaticList;
}

interface UiSdkApiMember {
  readonly ast: { readonly value: Node };
  /** `function` for methods, function values and shorthand functions. */
  readonly kind: "function" | "value";
  readonly name: string;
}

/**
 * `api`'s returned object. `unknown` (with an `api-not-object-literal`
 * boundary) when it isn't an object literal the index can read.
 */
type UiSdkPrimitiveApi =
  | { readonly kind: "absent" }
  | {
      readonly hasSpread: boolean;
      readonly kind: "object";
      readonly members: readonly UiSdkApiMember[];
    }
  | { readonly kind: "unknown" };

interface UiSdkPrimitiveAgentKey {
  readonly actions: UiSdkStaticList;
  /** Whether `agent` comes after `api`; `null` when there's no `api`. */
  readonly afterApi: boolean | null;
  /** Whether `agent` comes after `slots`; `null` when there's no `slots`. */
  readonly afterSlots: boolean | null;
  readonly ast: { readonly value: Expression };
  /** The agent object's keys, or `null` when it isn't an object literal. */
  readonly keys: readonly string[] | null;
  readonly line: number;
}

interface UiSdkPrimitive extends UiSdkLocation {
  readonly agent: UiSdkPrimitiveAgentKey | null;
  readonly api: UiSdkPrimitiveApi;
  readonly ast: {
    readonly api: Node | null;
    readonly call: CallExpression;
    readonly config: ObjectLiteralExpression | null;
    readonly state: Node | null;
    readonly sync: Node | null;
  };
  /** The variable the primitive is bound to, if any. */
  readonly binding: string | null;
  readonly controlled: UiSdkStaticList;
  /** The names the primitive's module exports it under, sorted. */
  readonly exportNames: readonly string[];
  readonly id: string;
  /** Config keys in source order; a spread is written `...`. */
  readonly keyOrder: readonly string[];
  readonly live: UiSdkStaticList;
  readonly name: UiSdkStaticString;
  readonly optionKeys: readonly string[] | null;
  /** `null` when the definition can't be read. */
  readonly slots: readonly UiSdkSlot[] | null;
  /** `null` when `state` doesn't return an object literal. */
  readonly stateKeys: readonly string[] | null;
  readonly sync: boolean;
}

// ---------------------------------------------------------------------------
// Parts maps

type UiSdkPrimitiveRef =
  | {
      readonly kind: "outside-scan";
      readonly exportName: string;
      readonly specifier: string;
    }
  | { readonly kind: "resolved"; readonly primitive: string }
  | { readonly expression: string; readonly kind: "unresolved" };

interface UiSdkGeneratedPart {
  /** `Root`, or the slot's name in Pascal case (`tab-icon` → `TabIcon`). */
  readonly part: string;
  readonly slot: string;
  /** The mapped tag, or `null` for an untagged root or a non-literal tag. */
  readonly tag: string | null;
}

interface UiSdkPartsBinding {
  readonly localName: string;
  readonly part: string;
}

interface UiSdkPartsMap extends UiSdkLocation {
  readonly ast: { readonly call: CallExpression };
  /** Destructured outputs: `const { Root: RatingRoot } = createParts(...)`. */
  readonly bindings: readonly UiSdkPartsBinding[];
  /** Exported outputs: `export { RatingRoot }`, sorted by export name. */
  readonly exports: readonly {
    readonly exportName: string;
    readonly part: string;
  }[];
  readonly id: string;
  /** `const parts = createParts(...)`, read as `<parts.Root>`. */
  readonly objectBinding: string | null;
  /** `Root` first, then every mapped slot in source order. */
  readonly parts: readonly UiSdkGeneratedPart[];
  readonly primitive: UiSdkPrimitiveRef;
}

/** A project module whose exports are parts, for the component matcher. */
interface UiSdkLocalPartModule {
  readonly file: string;
  /** Sorted by export name. An exported parts object is written `parts.Root`. */
  readonly parts: readonly (UiSdkPartRef & { readonly exportName: string })[];
}

// ---------------------------------------------------------------------------
// The agent bridge

/**
 * Where a call sits.
 * - `module`: top level of the module.
 * - `component` / `hook`: inside a PascalCase function or a `use*` function
 *   (the outermost named function decides).
 * - `function`: inside any other function.
 * `hookCall` is the nearest enclosing `use*` call (`useEffect`), if any.
 */
interface UiSdkScope {
  readonly hookCall: string | null;
  readonly kind: "component" | "function" | "hook" | "module";
  readonly owner: string | null;
}

/** An `allow` option, traced as far as the file it's in. */
type UiSdkFunctionRef =
  | { readonly kind: "absent" }
  | {
      readonly ast: { readonly node: Node };
      readonly kind: "inline";
      readonly line: number;
    }
  | {
      readonly ast: { readonly node: Node };
      readonly kind: "local";
      readonly line: number;
      readonly name: string;
    }
  | {
      readonly exportName: string;
      readonly kind: "imported";
      readonly name: string;
      readonly specifier: string;
    }
  | {
      readonly ast: { readonly node: Node };
      readonly expression: string;
      readonly kind: "unresolved";
    };

type UiSdkOptionsKind = "absent" | "object" | "other";

interface UiSdkAgentSite extends UiSdkLocation {
  readonly allow: UiSdkFunctionRef;
  readonly ast: { readonly call: CallExpression };
  readonly binding: string | null;
  readonly exportNames: readonly string[];
  readonly id: string;
  readonly optionKeys: readonly string[] | null;
  readonly options: UiSdkOptionsKind;
  readonly scope: UiSdkScope;
  readonly specifier: string;
  readonly useClient: boolean;
}

/** `Object.assign(window, { agent })` or `window.agent = agent`. */
interface UiSdkExposure extends UiSdkLocation {
  readonly ast: { readonly node: Node };
  /** Agent site ids the assigned values resolve to, sorted. */
  readonly bridges: readonly string[];
  readonly guard: UiSdkGuard;
  readonly kind: "assignment" | "object-assign";
  /** The global property names set, or `null` when unreadable. */
  readonly properties: readonly string[] | null;
  readonly target: "globalThis" | "self" | "window";
}

type UiSdkUnregisterUse =
  | "call"
  | "effect-cleanup"
  | "hot-dispose"
  | "on-destroy"
  | "passed";

interface UiSdkRegisterToolsSite extends UiSdkLocation {
  /** The first argument, and the agent site it resolves to. */
  readonly agent: {
    readonly bridge: string | null;
    readonly expression: string;
  };
  readonly allow: UiSdkFunctionRef;
  readonly ast: { readonly call: CallExpression };
  readonly id: string;
  readonly options: UiSdkOptionsKind;
  readonly scope: UiSdkScope;
  readonly specifier: string;
  readonly unregister: {
    readonly binding: string | null;
    /** Whether the returned unregister function is kept at all. */
    readonly kept: boolean;
    /** How it's used, sorted and unique. */
    readonly uses: readonly UiSdkUnregisterUse[];
  };
}

interface UiSdkAgentToolsUse extends UiSdkLocation {
  readonly specifier: string;
  readonly usage: "argument" | "call" | "member" | "reference" | "spread";
}

interface UiSdkModuleImporter extends UiSdkLocation {
  /** Set for dynamic imports; `null` for static imports. */
  readonly guard: UiSdkGuard | null;
  readonly kind: "dynamic" | "static";
  readonly useClient: boolean;
}

/** A module that holds a bridge site, and every scanned file importing it. */
interface UiSdkBridgeModule {
  readonly file: string;
  readonly importers: readonly UiSdkModuleImporter[];
  readonly useClient: boolean;
}

interface UiSdkBridge {
  readonly agents: readonly UiSdkAgentSite[];
  readonly exposures: readonly UiSdkExposure[];
  readonly modules: readonly UiSdkBridgeModule[];
  readonly registrations: readonly UiSdkRegisterToolsSite[];
  readonly toolsUses: readonly UiSdkAgentToolsUse[];
}

// ---------------------------------------------------------------------------
// Marks, native controls and boundaries

type UiSdkMarkValue =
  | { readonly kind: "attribute-only" }
  | {
      readonly branches: readonly UiSdkStaticValue[] | null;
      readonly kind: "conditional";
    }
  | { readonly kind: "expression" }
  | { readonly kind: "static"; readonly value: UiSdkStaticValue }
  | { readonly kind: "template" };

interface UiSdkMark extends UiSdkLocation {
  readonly ast: { readonly node: Node | null };
  /** Whether it comes from a conditional spread. */
  readonly conditional: boolean;
  /** Whether it's one of `data-agent-confirm`, `-hidden` or `-secret`. */
  readonly known: boolean;
  readonly name: string;
  /** The part instance the mark is written on, if any. */
  readonly partInstance: string | null;
  /** The element's tag, or `null` in an HTML template. */
  readonly tagName: string | null;
  readonly value: UiSdkMarkValue;
  readonly via: "attribute" | "html" | "spread";
}

type UiSdkNativeTag = "a" | "button" | "input" | "select" | "textarea";

/** Where an indexed element sits relative to the UI SDK parts around it. */
interface UiSdkPlacedElement extends UiSdkElementFacts, UiSdkLocation {
  readonly ast: { readonly opening: JsxOpeningLikeElement };
  /** The nearest enclosing part instance, if any. */
  readonly insidePart: string | null;
  /** The part instance whose `render` prop holds this element, if any. */
  readonly renderOf: string | null;
}

/**
 * `imports-ui-sdk` when the file uses UI SDK itself, `rendered` when a UI SDK
 * file mounts it (the render graph's mounted set).
 */
type UiSdkElementOrigin = "imports-ui-sdk" | "rendered";

interface UiSdkNativeControl extends UiSdkPlacedElement {
  readonly origin: UiSdkElementOrigin;
  readonly tag: UiSdkNativeTag;
}

/**
 * A framework link (`next/link`, React Router or TanStack Router `Link`), in
 * the same files as native controls. The bridge can't press it unless it's a
 * part's `render` element.
 */
interface UiSdkRouterLink extends UiSdkPlacedElement {
  readonly origin: UiSdkElementOrigin;
  readonly specifier: string;
}

/** An intrinsic element with a `role` attribute, in any scanned file. */
interface UiSdkRoleElement extends UiSdkPlacedElement {
  readonly role: UiSdkAttributeValue;
}

type UiSdkBoundaryReason =
  | "api-not-object-literal"
  | "bridge-options-unresolved"
  | "computed-part-name"
  | "primitive-config-unresolved"
  | "primitive-outside-scan"
  | "primitive-unresolved"
  | "slots-not-object-literal"
  | "unknown-part"
  | "unresolvable-spread";

/**
 * Something the index can't see through. Rules turn these into advisories
 * that cite `message`, never into fails.
 */
interface UiSdkBoundary extends UiSdkLocation {
  readonly message: string;
  readonly reason: UiSdkBoundaryReason;
  /** What the boundary is about: a part, primitive or call name. */
  readonly subject: string;
}

interface UiSdkDetection {
  /** `project.uiSdk` is set (a UI SDK package is declared). */
  readonly declared: boolean;
  /** Some scanned file imports `@ui-sdk/*`. */
  readonly imported: boolean;
  /** Some scanned file imports `@ui-sdk/react` or one of its entries. */
  readonly reactImported: boolean;
}

interface UiSdkIndex {
  readonly boundaries: readonly UiSdkBoundary[];
  readonly bridge: UiSdkBridge;
  readonly detection: UiSdkDetection;
  /** Files that import `@ui-sdk/*`, sorted. */
  readonly files: readonly string[];
  readonly imports: readonly UiSdkImport[];
  readonly localPartModules: readonly UiSdkLocalPartModule[];
  readonly marks: readonly UiSdkMark[];
  readonly nativeControls: readonly UiSdkNativeControl[];
  readonly partInstances: readonly UiSdkPartInstance[];
  readonly partsMaps: readonly UiSdkPartsMap[];
  readonly primitives: readonly UiSdkPrimitive[];
  /**
   * Resolves project-local part modules for `matchComponentModule`. A
   * function, so `serializeUiSdkIndex` leaves it out.
   */
  readonly resolveLocalPartModule: LocalPartModuleResolver;
  readonly roleElements: readonly UiSdkRoleElement[];
  readonly routerLinks: readonly UiSdkRouterLink[];
}

export type {
  UiSdkAgentSite,
  UiSdkAgentToolsUse,
  UiSdkAncestor,
  UiSdkApiMember,
  UiSdkAttribute,
  UiSdkAttributeValue,
  UiSdkBoundary,
  UiSdkBoundaryReason,
  UiSdkBridge,
  UiSdkBridgeModule,
  UiSdkDetection,
  UiSdkElementFacts,
  UiSdkElementOrigin,
  UiSdkExposure,
  UiSdkExpressionKind,
  UiSdkFunctionRef,
  UiSdkGeneratedPart,
  UiSdkGuard,
  UiSdkImport,
  UiSdkImportKind,
  UiSdkIndex,
  UiSdkLocalPartModule,
  UiSdkLocation,
  UiSdkMark,
  UiSdkMarkValue,
  UiSdkModuleImporter,
  UiSdkNativeControl,
  UiSdkNativeTag,
  UiSdkOptionsKind,
  UiSdkPartInstance,
  UiSdkPartRef,
  UiSdkPartResolution,
  UiSdkPartsBinding,
  UiSdkPartsMap,
  UiSdkPlacedElement,
  UiSdkPrimitive,
  UiSdkPrimitiveAgentKey,
  UiSdkPrimitiveApi,
  UiSdkPrimitiveRef,
  UiSdkRegisterToolsSite,
  UiSdkRenderProp,
  UiSdkRoleElement,
  UiSdkRouterLink,
  UiSdkScope,
  UiSdkSlot,
  UiSdkSlotField,
  UiSdkSpread,
  UiSdkStaticList,
  UiSdkStaticString,
  UiSdkStaticValue,
  UiSdkUnregisterUse,
};
