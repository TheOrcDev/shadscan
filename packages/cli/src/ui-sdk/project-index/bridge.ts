import {
  type BinaryExpression,
  type CallExpression,
  type Expression,
  isArrowFunction,
  isAsExpression,
  isAwaitExpression,
  isCallExpression,
  isElementAccessExpression,
  isIdentifier,
  isImportDeclaration,
  isMethodDeclaration,
  isNonNullExpression,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isReturnStatement,
  isSatisfiesExpression,
  isSpreadAssignment,
  isSpreadElement,
  isStringLiteral,
  isTypeAssertionExpression,
  isVariableDeclaration,
  type Node,
  type ObjectLiteralExpression,
} from "typescript";
import { getNamedFunctionDeclarations, walkNodes } from "../../ast";
import { compareCodeUnits } from "../../deterministic-order";
import type { BoundaryCollector } from "./boundaries";
import type { FileCallScan, UiSdkCall } from "./calls";
import { getExportNames, type IndexedFile } from "./files";
import { getGlobalTarget, getGuard } from "./guards";
import {
  createLinkTargets,
  findExport,
  type LinkTargets,
  type ModuleLinker,
} from "./links";
import { getLocationId, sortByLocation } from "./paths";
import {
  getCalleeName,
  getEnclosingFunction,
  getScope,
  isEffectCallback,
} from "./scope";
import {
  getCompactText,
  getEntryExpression,
  getNodePosition,
  getObjectEntries,
  getObjectEntry,
  isFunctionLikeNode,
  unwrapExpression,
} from "./syntax";
import type {
  UiSdkAgentSite,
  UiSdkAgentToolsUse,
  UiSdkBridge,
  UiSdkBridgeModule,
  UiSdkExposure,
  UiSdkFunctionRef,
  UiSdkModuleImporter,
  UiSdkOptionsKind,
  UiSdkRegisterToolsSite,
  UiSdkUnregisterUse,
} from "./types";

const HOT_DISPOSE_CALLEES = new Set([
  "import.meta.hot.dispose",
  "import.meta.webpackHot.dispose",
]);
const AGENT_PROPERTY = "agent";

interface ScannedFile {
  readonly file: IndexedFile;
  readonly scan: FileCallScan;
}

interface BridgeContext {
  readonly boundaries: BoundaryCollector;
  readonly linker: ModuleLinker;
}

const getLocation = (
  file: IndexedFile,
  node: Node
): { column: number; file: string; line: number } => {
  const position = getNodePosition(file.sourceFile, node);
  return { column: position.column, file: file.path, line: position.line };
};

const isTransparentWrapper = (node: Node): boolean =>
  isParenthesizedExpression(node) ||
  isAsExpression(node) ||
  isSatisfiesExpression(node) ||
  isNonNullExpression(node) ||
  isAwaitExpression(node) ||
  isTypeAssertionExpression(node);

/** Climbs past parentheses, `await` and type assertions around a node. */
const getOuterExpression = (node: Node): Node => {
  let current = node;

  while (current.parent && isTransparentWrapper(current.parent)) {
    current = current.parent;
  }

  return current;
};

const getCallBinding = (call: CallExpression): string | null => {
  const { parent } = getOuterExpression(call);
  return parent && isVariableDeclaration(parent) && isIdentifier(parent.name)
    ? parent.name.text
    : null;
};

const readFunctionRef = (
  file: IndexedFile,
  node: Node | null
): UiSdkFunctionRef => {
  if (!node) {
    return { kind: "absent" };
  }

  const line = getNodePosition(file.sourceFile, node).line;

  if (isMethodDeclaration(node)) {
    return { ast: { node }, kind: "inline", line };
  }

  const expression = unwrapExpression(node as Expression);

  if (isFunctionLikeNode(expression)) {
    return { ast: { node: expression }, kind: "inline", line };
  }

  if (isIdentifier(expression)) {
    const [declaration] = getNamedFunctionDeclarations(
      file.sourceFile,
      expression.text
    );

    if (declaration) {
      return {
        ast: { node: declaration.node },
        kind: "local",
        line: getNodePosition(file.sourceFile, declaration.node).line,
        name: expression.text,
      };
    }

    const binding = file.importsByLocal.get(expression.text);

    if (binding) {
      return {
        exportName: binding.importedName ?? "*",
        kind: "imported",
        name: expression.text,
        specifier: binding.specifier,
      };
    }
  }

  return {
    ast: { node: expression },
    expression: getCompactText(file.sourceFile, expression),
    kind: "unresolved",
  };
};

interface OptionsReading {
  readonly allow: UiSdkFunctionRef;
  readonly keys: string[] | null;
  readonly kind: UiSdkOptionsKind;
}

const readOptions = (
  context: BridgeContext,
  file: IndexedFile,
  options: Expression | undefined,
  subject: string
): OptionsReading => {
  if (!options) {
    return { allow: { kind: "absent" }, keys: null, kind: "absent" };
  }

  const object = unwrapExpression(options);

  if (!isObjectLiteralExpression(object)) {
    context.boundaries.add(file, options, "bridge-options-unresolved", subject);
    return { allow: { kind: "absent" }, keys: null, kind: "other" };
  }

  const entries = getObjectEntries(object);
  const allowEntry = getObjectEntry(object, "allow");

  if (entries.some((entry) => entry.spread)) {
    context.boundaries.add(
      file,
      object,
      "unresolvable-spread",
      `the options of ${subject}`
    );
  }

  return {
    allow: readFunctionRef(
      file,
      allowEntry ? (getEntryExpression(allowEntry) ?? allowEntry.value) : null
    ),
    keys: entries.flatMap((entry) => (entry.name === null ? [] : [entry.name])),
    kind: "object",
  };
};

const readAgentSite = (
  context: BridgeContext,
  file: IndexedFile,
  { call, specifier }: UiSdkCall
): UiSdkAgentSite => {
  const location = getLocation(file, call);
  const binding = getCallBinding(call);
  const options = readOptions(context, file, call.arguments[0], "createAgent");

  return {
    ...location,
    allow: options.allow,
    ast: { call },
    binding,
    exportNames: getExportNames(file, binding),
    id: getLocationId(location),
    optionKeys: options.keys,
    options: options.kind,
    scope: getScope(call),
    specifier,
    useClient: file.useClient,
  };
};

/** Traces an expression to the agent site whose bridge it is. */
interface BridgeResolver {
  readonly resolve: (
    file: IndexedFile,
    expression: Expression
  ) => string | null;
  readonly targets: LinkTargets;
}

const createBridgeResolver = (
  linker: ModuleLinker,
  agents: readonly UiSdkAgentSite[]
): BridgeResolver => {
  const byCall = new Map(agents.map((agent) => [agent.ast.call, agent]));
  const byFile = new Map<string, UiSdkAgentSite[]>();

  for (const agent of agents) {
    byFile.set(agent.file, [...(byFile.get(agent.file) ?? []), agent]);
  }

  const targetFiles = [...byFile.keys()].flatMap(
    (filePath) => linker.fileAt(filePath) ?? []
  );
  const targets = createLinkTargets(targetFiles);
  const findExported = (
    file: IndexedFile,
    name: string
  ): UiSdkAgentSite | null =>
    byFile.get(file.path)?.find((agent) => agent.exportNames.includes(name)) ??
    null;

  const resolve = (
    file: IndexedFile,
    expression: Expression
  ): string | null => {
    const unwrapped = unwrapExpression(expression);
    const direct = isCallExpression(unwrapped) ? byCall.get(unwrapped) : null;

    if (direct) {
      return direct.id;
    }

    if (!isIdentifier(unwrapped)) {
      return null;
    }

    const local = byFile
      .get(file.path)
      ?.find((agent) => agent.binding === unwrapped.text);

    if (local) {
      return local.id;
    }

    const binding = file.importsByLocal.get(unwrapped.text);
    const target = binding?.importedName
      ? linker.resolve(file.absolutePath, binding.specifier, targets)
      : null;
    return target && binding?.importedName
      ? (findExport(linker, target, binding.importedName, findExported)?.id ??
          null)
      : null;
  };

  return { resolve, targets };
};

/** Whether `node` is what an effect callback returns, as its cleanup. */
const isReturnedFromEffect = (node: Node): boolean => {
  const outer = getOuterExpression(node);
  const { parent } = outer;

  if (parent && isReturnStatement(parent)) {
    const owner = getEnclosingFunction(parent);
    return owner !== null && isEffectCallback(owner);
  }

  return (
    parent !== undefined &&
    isArrowFunction(parent) &&
    parent.body === outer &&
    isEffectCallback(parent)
  );
};

const classifyUnregisterUse = (
  file: IndexedFile,
  reference: Node
): UiSdkUnregisterUse => {
  const { parent } = reference;

  if (isCallExpression(parent) && parent.expression === reference) {
    const owner = getEnclosingFunction(parent);
    return owner && isReturnedFromEffect(owner) ? "effect-cleanup" : "call";
  }

  if (isCallExpression(parent)) {
    const callee = getCompactText(file.sourceFile, parent.expression);

    if (HOT_DISPOSE_CALLEES.has(callee)) {
      return "hot-dispose";
    }

    return getCalleeName(parent.expression) === "onDestroy"
      ? "on-destroy"
      : "passed";
  }

  return isReturnedFromEffect(reference) ? "effect-cleanup" : "passed";
};

const isReferenceTo = (node: Node, name: string): boolean => {
  if (!(isIdentifier(node) && node.text === name)) {
    return false;
  }

  const { parent } = node;
  return !(
    (isVariableDeclaration(parent) && parent.name === node) ||
    (isPropertyAccessExpression(parent) && parent.name === node)
  );
};

const readUnregister = (
  file: IndexedFile,
  call: CallExpression
): UiSdkRegisterToolsSite["unregister"] => {
  const binding = getCallBinding(call);

  if (!binding) {
    return isReturnedFromEffect(call)
      ? { binding: null, kept: true, uses: ["effect-cleanup"] }
      : { binding: null, kept: false, uses: [] };
  }

  const uses = new Set<UiSdkUnregisterUse>();

  walkNodes(file.sourceFile, (node) => {
    if (isReferenceTo(node, binding)) {
      uses.add(classifyUnregisterUse(file, node));
    }
  });

  return { binding, kept: true, uses: [...uses].sort(compareCodeUnits) };
};

const readRegistration = (
  context: BridgeContext,
  bridges: BridgeResolver,
  file: IndexedFile,
  { call, specifier }: UiSdkCall
): UiSdkRegisterToolsSite => {
  const location = getLocation(file, call);
  const [agentArgument, optionsArgument] = call.arguments;
  const options = readOptions(context, file, optionsArgument, "registerTools");

  return {
    ...location,
    agent: {
      bridge: agentArgument ? bridges.resolve(file, agentArgument) : null,
      expression: agentArgument
        ? getCompactText(file.sourceFile, agentArgument)
        : "",
    },
    allow: options.allow,
    ast: { call },
    id: getLocationId(location),
    options: options.kind,
    scope: getScope(call),
    specifier,
    unregister: readUnregister(file, call),
  };
};

const readAssignedProperty = (node: BinaryExpression): string[] | null => {
  const left = unwrapExpression(node.left);

  if (isPropertyAccessExpression(left)) {
    return [left.name.text];
  }

  if (
    isElementAccessExpression(left) &&
    isStringLiteral(left.argumentExpression)
  ) {
    return [left.argumentExpression.text];
  }

  return null;
};

interface AssignedSources {
  properties: string[] | null;
  readonly values: Expression[];
}

const readAssignObject = (
  object: ObjectLiteralExpression,
  sources: AssignedSources
): void => {
  for (const entry of getObjectEntries(object)) {
    if (entry.spread || entry.name === null) {
      sources.properties = null;
    } else {
      sources.properties?.push(entry.name);
    }

    const value = entry.spread
      ? (entry.value as Expression)
      : getEntryExpression(entry);
    if (value) {
      sources.values.push(value);
    }
  }
};

/** The properties and values `Object.assign(window, …)` sets. */
const readAssignSources = (call: CallExpression): AssignedSources => {
  const sources: AssignedSources = { properties: [], values: [] };

  for (const source of call.arguments.slice(1)) {
    const object = unwrapExpression(source);

    if (isObjectLiteralExpression(object)) {
      readAssignObject(object, sources);
    } else {
      sources.properties = null;
      sources.values.push(source);
    }
  }

  return sources;
};

const readExposure = (
  bridges: BridgeResolver,
  file: IndexedFile,
  node: BinaryExpression | CallExpression
): UiSdkExposure | null => {
  const isCall = isCallExpression(node);
  const targetExpression = isCall
    ? node.arguments[0]
    : (unwrapExpression(node.left) as { expression?: Expression }).expression;
  const target = targetExpression ? getGlobalTarget(targetExpression) : null;

  if (!target) {
    return null;
  }

  const { properties, values } = isCall
    ? readAssignSources(node)
    : { properties: readAssignedProperty(node), values: [node.right] };
  const bridgeIds = [
    ...new Set(values.flatMap((value) => bridges.resolve(file, value) ?? [])),
  ].sort(compareCodeUnits);

  if (bridgeIds.length === 0 && !properties?.includes(AGENT_PROPERTY)) {
    return null;
  }

  return {
    ...getLocation(file, node),
    ast: { node },
    bridges: bridgeIds,
    guard: getGuard(file.sourceFile, node),
    kind: isCall ? "object-assign" : "assignment",
    properties,
    target,
  };
};

const getToolsUsage = (node: Expression): UiSdkAgentToolsUse["usage"] => {
  const { parent } = node;

  if (isPropertyAccessExpression(parent) && parent.expression === node) {
    return "member";
  }

  if (isCallExpression(parent)) {
    return parent.expression === node ? "call" : "argument";
  }

  return isSpreadElement(parent) || isSpreadAssignment(parent)
    ? "spread"
    : "reference";
};

/** The import declaration a binding belongs to, for importer locations. */
const getImportStatement = (node: Node): Node => {
  let current = node;

  while (current.parent && !isImportDeclaration(current)) {
    current = current.parent;
  }

  return isImportDeclaration(current) ? current : node;
};

const readImporters = (
  files: readonly IndexedFile[],
  scans: ReadonlyMap<IndexedFile, FileCallScan>,
  linker: ModuleLinker,
  moduleFiles: readonly IndexedFile[]
): Map<IndexedFile, UiSdkModuleImporter[]> => {
  const targets = createLinkTargets(moduleFiles);
  const importers = new Map<IndexedFile, UiSdkModuleImporter[]>(
    moduleFiles.map((file) => [file, []])
  );
  const add = (
    importer: IndexedFile,
    specifier: string,
    node: Node,
    guard: UiSdkModuleImporter["guard"]
  ): void => {
    const target = linker.resolve(importer.absolutePath, specifier, targets);

    if (!target || target === importer) {
      return;
    }

    importers.get(target)?.push({
      ...getLocation(importer, node),
      guard,
      kind: guard ? "dynamic" : "static",
      useClient: importer.useClient,
    });
  };

  for (const file of files) {
    for (const fileImport of file.imports) {
      if (!fileImport.typeOnly) {
        add(
          file,
          fileImport.specifier,
          getImportStatement(fileImport.node),
          null
        );
      }
    }

    for (const call of scans.get(file)?.dynamicImports ?? []) {
      const [argument] = call.arguments;
      if (argument && isStringLiteral(argument)) {
        add(file, argument.text, call, getGuard(file.sourceFile, call));
      }
    }
  }

  return importers;
};

const dedupeImporters = (
  importers: UiSdkModuleImporter[]
): UiSdkModuleImporter[] => {
  const seen = new Set<string>();
  return sortByLocation(importers).filter((importer) => {
    const key = getLocationId(importer);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

interface BridgeInput {
  readonly boundaries: BoundaryCollector;
  readonly files: readonly IndexedFile[];
  readonly linker: ModuleLinker;
  /** Call scans of every walked file; the bridge reads the UI SDK ones first. */
  readonly scans: ReadonlyMap<IndexedFile, FileCallScan>;
}

/** Every agent bridge site, from the files' call scans. */
const buildBridge = ({
  boundaries,
  files,
  linker,
  scans,
}: BridgeInput): UiSdkBridge => {
  const context: BridgeContext = { boundaries, linker };
  const scanned: ScannedFile[] = [...scans].map(([file, scan]) => ({
    file,
    scan,
  }));
  const agents = sortByLocation(
    scanned.flatMap(({ file, scan }) =>
      scan.calls.createAgent.map((call) => readAgentSite(context, file, call))
    )
  );
  const bridges = createBridgeResolver(linker, agents);
  const registrations = sortByLocation(
    scanned.flatMap(({ file, scan }) =>
      scan.calls.registerTools.map((call) =>
        readRegistration(context, bridges, file, call)
      )
    )
  );
  const exposures = sortByLocation(
    scanned.flatMap(({ file, scan }) =>
      scan.exposures.flatMap((node) => readExposure(bridges, file, node) ?? [])
    )
  );
  const toolsUses = sortByLocation(
    scanned.flatMap(({ file, scan }) =>
      scan.agentToolsUses.map(({ node, specifier }) => ({
        ...getLocation(file, node),
        specifier,
        usage: getToolsUsage(node),
      }))
    )
  );
  const modulePaths = new Set(
    [...agents, ...registrations, ...exposures].map((site) => site.file)
  );
  const moduleFiles = [...modulePaths]
    .sort(compareCodeUnits)
    .flatMap((filePath) => linker.fileAt(filePath) ?? []);
  const importers = readImporters(files, scans, linker, moduleFiles);
  const modules: UiSdkBridgeModule[] = moduleFiles.map((file) => ({
    file: file.path,
    importers: dedupeImporters(importers.get(file) ?? []),
    useClient: file.useClient,
  }));

  return { agents, exposures, modules, registrations, toolsUses };
};

/**
 * Files outside the UI SDK set that the bridge may still reach: files that
 * import a module creating a bridge (for `window.agent = agent`), and files
 * with dynamic imports (a bridge loaded behind a development check).
 */
const getBridgeNeighbourFiles = (
  files: readonly IndexedFile[],
  scans: ReadonlyMap<IndexedFile, FileCallScan>,
  linker: ModuleLinker
): IndexedFile[] => {
  const bridgeFiles = [...scans]
    .filter(
      ([, scan]) =>
        scan.calls.createAgent.length > 0 || scan.calls.registerTools.length > 0
    )
    .map(([file]) => file);
  const targets = createLinkTargets(bridgeFiles);

  return files.filter(
    (file) =>
      !scans.has(file) &&
      (file.parsed.content.includes("import(") ||
        file.imports.some(
          (fileImport) =>
            linker.resolve(file.absolutePath, fileImport.specifier, targets) !==
            null
        ))
  );
};

export { buildBridge, getBridgeNeighbourFiles };
