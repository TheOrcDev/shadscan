import {
  type CallExpression,
  type Expression,
  isArrowFunction,
  isCallExpression,
  isExportAssignment,
  isFunctionExpression,
  isIdentifier,
  isMethodDeclaration,
  isObjectLiteralExpression,
  isVariableDeclaration,
  type Node,
  type ObjectLiteralExpression,
} from "typescript";
import { getNamedFunctionDeclarations } from "../../ast";
import type { BoundaryCollector } from "./boundaries";
import type { UiSdkCall } from "./calls";
import { getExportNames, type IndexedFile } from "./files";
import { getLocationId } from "./paths";
import {
  getEntryExpression,
  getNodePosition,
  getObjectEntries,
  getObjectEntry,
  getReturnedObjectLiteral,
  getStaticString,
  getStaticValue,
  isFunctionEntry,
  isFunctionLikeNode,
  type ObjectEntry,
  toStaticList,
  toStaticString,
  unwrapExpression,
} from "./syntax";
import type {
  UiSdkApiMember,
  UiSdkPrimitive,
  UiSdkPrimitiveAgentKey,
  UiSdkPrimitiveApi,
  UiSdkSlot,
  UiSdkSlotField,
} from "./types";

const SPREAD_KEY = "...";
const COMPUTED_KEY = "[computed]";

/** An entry's value node: the expression, or the method itself. */
const getEntryNode = (entry: ObjectEntry | null): Node | null =>
  entry ? (getEntryExpression(entry) ?? entry.value) : null;

const getKeyOrder = (config: ObjectLiteralExpression): string[] =>
  getObjectEntries(config).map((entry) => {
    if (entry.spread) {
      return SPREAD_KEY;
    }
    return entry.name ?? COMPUTED_KEY;
  });

/** Keys of the object literal a function returns, or null if unreadable. */
const getReturnedKeys = (fn: Node | null): string[] | null => {
  const object = getReturnedObjectLiteral(fn);

  if (!object) {
    return null;
  }

  const keys: string[] = [];

  for (const entry of getObjectEntries(object)) {
    if (entry.name === null) {
      return null;
    }
    keys.push(entry.name);
  }

  return keys;
};

const getObjectKeys = (node: Node | null): string[] | null => {
  if (!node) {
    return [];
  }

  const unwrapped = unwrapExpression(node as Expression);

  if (!isObjectLiteralExpression(unwrapped)) {
    return null;
  }

  const keys: string[] = [];

  for (const entry of getObjectEntries(unwrapped)) {
    if (entry.name === null) {
      return null;
    }
    keys.push(entry.name);
  }

  return keys;
};

/** Whether a shorthand api member names a function declared inside `api`. */
const isLocalFunction = (
  file: IndexedFile,
  apiNode: Node,
  name: string
): boolean =>
  getNamedFunctionDeclarations(file.sourceFile, name).some(
    (declaration) =>
      declaration.node.pos >= apiNode.pos && declaration.node.end <= apiNode.end
  );

const readApiMember = (
  file: IndexedFile,
  apiNode: Node,
  entry: ObjectEntry
): UiSdkApiMember | null => {
  if (entry.name === null) {
    return null;
  }

  const isFunction =
    isFunctionEntry(entry) ||
    (isIdentifier(entry.value) && isLocalFunction(file, apiNode, entry.name));

  return {
    ast: { value: entry.value },
    kind: isFunction ? "function" : "value",
    name: entry.name,
  };
};

const readApi = (
  file: IndexedFile,
  apiNode: Node | null,
  report: () => void
): UiSdkPrimitiveApi => {
  if (!apiNode) {
    return { kind: "absent" };
  }

  const object = getReturnedObjectLiteral(apiNode);

  if (!object) {
    report();
    return { kind: "unknown" };
  }

  const entries = getObjectEntries(object);
  const members: UiSdkApiMember[] = [];

  for (const entry of entries) {
    const member = readApiMember(file, apiNode, entry);
    if (member) {
      members.push(member);
    }
  }

  return {
    hasSpread: entries.some((entry) => entry.spread),
    kind: "object",
    members,
  };
};

const readNoneReason = (object: ObjectLiteralExpression): string | null =>
  getStaticString(getEntryExpression(getObjectEntry(object, "none")));

/** Reads `role`, `focus`, `press` or `keys` from a slot definition. */
const readSlotField = (node: Node | null): UiSdkSlotField => {
  if (!node) {
    return { kind: "absent" };
  }

  if (isMethodDeclaration(node)) {
    return { kind: "function" };
  }

  const expression = unwrapExpression(node as Expression);

  if (isFunctionLikeNode(expression)) {
    return { kind: "function" };
  }

  const list = toStaticList(expression);

  if (list.kind === "static") {
    return { kind: "list", values: list.values };
  }

  if (
    isObjectLiteralExpression(expression) &&
    getObjectEntry(expression, "none")
  ) {
    return { kind: "none", reason: readNoneReason(expression) };
  }

  const value = getStaticValue(expression);
  return value ? { kind: "static", value: value.value } : { kind: "dynamic" };
};

const readEventNames = (onNode: Node | null): string[] | null => {
  if (!onNode) {
    return [];
  }

  return getObjectKeys(onNode);
};

/** The object literal passed to `slot(...)` or `slot<P>(...)`. */
const getSlotDefinition = (value: Node): ObjectLiteralExpression | null => {
  const expression = unwrapExpression(value as Expression);

  if (!isCallExpression(expression)) {
    return null;
  }

  const [argument] = expression.arguments;

  if (!argument) {
    return null;
  }

  const definition = unwrapExpression(argument);
  return isObjectLiteralExpression(definition) ? definition : null;
};

const readSlot = (file: IndexedFile, name: string, value: Node): UiSdkSlot => {
  const definition = getSlotDefinition(value);
  const field = (key: string): Node | null =>
    definition ? getEntryNode(getObjectEntry(definition, key)) : null;
  const on = field("on");
  const events = readEventNames(on);

  return {
    ast: {
      attrs: field("attrs"),
      bind: field("bind"),
      connect: field("connect"),
      definition,
      on,
      present: field("present"),
      state: field("state"),
      value,
    },
    fields: definition
      ? getObjectEntries(definition).map(
          (entry) => entry.name ?? (entry.spread ? SPREAD_KEY : COMPUTED_KEY)
        )
      : [],
    focus: readSlotField(field("focus")),
    keys: readSlotField(field("keys")),
    line: getNodePosition(file.sourceFile, value).line,
    name,
    on: definition ? events : null,
    onKeydown: events?.includes("keydown") ?? false,
    press: readSlotField(field("press")),
    resolved: definition !== null,
    role: readSlotField(field("role")),
    roles: toStaticList(field("roles") as Expression | null),
  };
};

interface PrimitiveContext {
  readonly boundaries: BoundaryCollector;
  readonly file: IndexedFile;
  readonly subject: string;
}

const readSlots = (
  context: PrimitiveContext,
  slotsNode: Node | null
): UiSdkSlot[] | null => {
  if (!slotsNode) {
    return [];
  }

  const object = getReturnedObjectLiteral(slotsNode);
  const { boundaries, file, subject } = context;

  if (!object) {
    boundaries.add(file, slotsNode, "slots-not-object-literal", subject);
    return null;
  }

  const slots: UiSdkSlot[] = [];

  for (const entry of getObjectEntries(object)) {
    if (entry.spread) {
      boundaries.add(
        file,
        entry.node,
        "unresolvable-spread",
        `the slots of ${subject}`
      );
      continue;
    }

    if (entry.name === null) {
      boundaries.add(file, entry.node, "slots-not-object-literal", subject);
      continue;
    }

    const slot = readSlot(file, entry.name, entry.value);
    if (!slot.resolved) {
      boundaries.add(file, entry.node, "slots-not-object-literal", subject);
    }
    slots.push(slot);
  }

  return slots;
};

const readAgentKey = (
  file: IndexedFile,
  config: ObjectLiteralExpression
): UiSdkPrimitiveAgentKey | null => {
  const keyOrder = getKeyOrder(config);
  const agentEntry = getObjectEntry(config, "agent");
  const agentValue = getEntryExpression(agentEntry);

  if (!(agentEntry && agentValue)) {
    return null;
  }

  const agentIndex = keyOrder.indexOf("agent");
  const isAfter = (key: string): boolean | null => {
    const index = keyOrder.indexOf(key);
    return index === -1 ? null : agentIndex > index;
  };
  const agentObject = unwrapExpression(agentValue);
  const actions = isObjectLiteralExpression(agentObject)
    ? toStaticList(getEntryExpression(getObjectEntry(agentObject, "actions")))
    : ({ kind: "dynamic" } as const);

  return {
    actions,
    afterApi: isAfter("api"),
    afterSlots: isAfter("slots"),
    ast: { value: agentValue },
    keys: getObjectKeys(agentValue),
    line: getNodePosition(file.sourceFile, agentEntry.node).line,
  };
};

/** The variable a `definePrimitive(...)` result is assigned to, if any. */
const getPrimitiveBinding = (call: CallExpression): string | null => {
  let current: Node = call;

  while (
    current.parent &&
    unwrapExpression(current.parent as Expression) === call
  ) {
    current = current.parent;
  }

  const { parent } = current;
  return parent && isVariableDeclaration(parent) && isIdentifier(parent.name)
    ? parent.name.text
    : null;
};

const getPrimitiveExportNames = (
  file: IndexedFile,
  call: CallExpression,
  binding: string | null
): string[] => {
  const names = getExportNames(file, binding);
  return isExportAssignment(call.parent) ? [...names, "default"] : names;
};

const createEmptyPrimitive = (
  file: IndexedFile,
  call: CallExpression,
  binding: string | null
): UiSdkPrimitive => {
  const position = getNodePosition(file.sourceFile, call);
  const location = {
    column: position.column,
    file: file.path,
    line: position.line,
  };

  return {
    ...location,
    agent: null,
    api: { kind: "unknown" },
    ast: { api: null, call, config: null, state: null, sync: null },
    binding,
    controlled: { kind: "dynamic" },
    exportNames: getPrimitiveExportNames(file, call, binding),
    id: getLocationId(location),
    keyOrder: [],
    live: { kind: "dynamic" },
    name: { kind: "dynamic" },
    optionKeys: null,
    slots: null,
    stateKeys: null,
    sync: false,
  };
};

const readStateKeys = (stateNode: Node | null): string[] | null => {
  if (!stateNode) {
    return [];
  }

  const target = isMethodDeclaration(stateNode)
    ? stateNode
    : unwrapExpression(stateNode as Expression);
  return isArrowFunction(target) ||
    isFunctionExpression(target) ||
    isMethodDeclaration(target)
    ? getReturnedKeys(target)
    : null;
};

/** Reads one `definePrimitive({...})` call. */
const readPrimitive = (
  file: IndexedFile,
  { call }: UiSdkCall,
  boundaries: BoundaryCollector
): UiSdkPrimitive => {
  const binding = getPrimitiveBinding(call);
  const empty = createEmptyPrimitive(file, call, binding);
  const [argument] = call.arguments;
  const config = argument ? unwrapExpression(argument) : null;
  const subject = binding ?? "definePrimitive";

  if (!(config && isObjectLiteralExpression(config))) {
    boundaries.add(file, call, "primitive-config-unresolved", subject);
    return empty;
  }

  const name = toStaticString(
    getEntryExpression(getObjectEntry(config, "name"))
  );
  const primitiveSubject = name.kind === "static" ? `"${name.value}"` : subject;
  const context = { boundaries, file, subject: primitiveSubject };
  const field = (key: string): Node | null =>
    getEntryNode(getObjectEntry(config, key));
  const apiNode = field("api");

  if (getObjectEntries(config).some((entry) => entry.spread)) {
    boundaries.add(
      file,
      config,
      "unresolvable-spread",
      `primitive ${primitiveSubject}`
    );
  }

  return {
    ...empty,
    agent: readAgentKey(file, config),
    api: readApi(file, apiNode, () =>
      boundaries.add(
        file,
        apiNode ?? config,
        "api-not-object-literal",
        primitiveSubject
      )
    ),
    ast: {
      api: apiNode,
      call,
      config,
      state: field("state"),
      sync: field("sync"),
    },
    controlled: toStaticList(field("controlled") as Expression | null),
    keyOrder: getKeyOrder(config),
    live: toStaticList(field("live") as Expression | null),
    name,
    optionKeys: getObjectKeys(field("options")),
    slots: readSlots(context, field("slots")),
    stateKeys: readStateKeys(field("state")),
    sync: field("sync") !== null,
  };
};

export { readPrimitive };
