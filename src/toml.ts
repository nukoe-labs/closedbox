/** A value read from a TOML file: a text, a number, a boolean, a list or a table. */
export type TomlValue = string | number | boolean | TomlValue[] | TomlTable;

/** A TOML table: names linked to values. */
export interface TomlTable {
  [key: string]: TomlValue;
}

/** The error thrown when a line of the file does not follow the supported TOML subset. */
export class TomlError extends Error {
  /** Builds the error with the line number, so that the person can find the mistake. */
  constructor(lineNumber: number, reason: string) {
    super(`closedbox.toml, line ${lineNumber}: ${reason}`);
    this.name = "TomlError";
  }
}

const TABLE_HEADER = /^\[([A-Za-z0-9_."-]+)\]$/u;
const KEY_VALUE = /^([A-Za-z0-9_-]+|"[^"]+")\s*=\s*(.+)$/u;
const INTEGER = /^-?\d+$/u;

/** Removes a comment that starts with # outside of a quoted text. */
function removeComment(line: string): string {
  let insideQuote = "";
  for (let index = 0; index < line.length; index += 1) {
    const character = line.charAt(index);
    if (insideQuote === "" && character === "#") {
      return line.slice(0, index);
    }
    insideQuote = updateQuoteState(insideQuote, line, index);
  }
  return line;
}

/** Tells whether an odd number of backslashes comes right before a position, so that the character there is escaped. */
function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  while (text.charAt(index - 1 - backslashes) === "\\") {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/** Tells which quote is open after reading the character at a position, given the quote open before it. */
function updateQuoteState(insideQuote: string, text: string, index: number): string {
  const character = text.charAt(index);
  if (character !== '"' && character !== "'") {
    return insideQuote;
  }
  if (insideQuote === "") {
    return character;
  }
  const isClosing = insideQuote === character && !(character === '"' && isEscaped(text, index));
  return isClosing ? "" : insideQuote;
}

/** Reads a basic text between double quotes and resolves its escape sequences. */
function readBasicString(text: string, lineNumber: number): string {
  try {
    return JSON.parse(text) as string;
  } catch {
    throw new TomlError(lineNumber, `the text ${text} is not closed or has a wrong escape sequence.`);
  }
}

/** Splits the inside of a list on the commas that are outside of quotes. */
function splitListItems(inside: string): string[] {
  const items: string[] = [];
  let current = "";
  let insideQuote = "";
  for (let index = 0; index < inside.length; index += 1) {
    const character = inside.charAt(index);
    if (insideQuote === "" && character === ",") {
      items.push(current);
      current = "";
      continue;
    }
    insideQuote = updateQuoteState(insideQuote, inside, index);
    current += character;
  }
  items.push(current);
  return items.map(trimText).filter(isNotEmpty);
}

/** Removes the spaces around a text. */
function trimText(text: string): string {
  return text.trim();
}

/** Tells whether a text is not empty. */
function isNotEmpty(text: string): boolean {
  return text !== "";
}

/** Reads one value: a text, a boolean, a whole number or a list. */
export function readValue(text: string, lineNumber: number): TomlValue {
  const value = text.trim();
  if (value.startsWith('"')) {
    return readBasicString(value, lineNumber);
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1);
  }
  if (value === "true" || value === "false") {
    return value === "true";
  }
  if (INTEGER.test(value)) {
    return Number(value);
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    return readList(value, lineNumber);
  }
  throw new TomlError(lineNumber, `the value ${value} is not supported (use a quoted text, true, false, a number or a list).`);
}

/** Reads a list written on one line, such as ["a", "b"]. */
function readList(value: string, lineNumber: number): TomlValue[] {
  const items = splitListItems(value.slice(1, -1));
  const values: TomlValue[] = [];
  for (const item of items) {
    values.push(readValue(item, lineNumber));
  }
  return values;
}

/**
 * Sets a key of a table as an own property. A plain assignment to `__proto__` would replace the prototype of the
 * table, or reach `Object.prototype` through a table of that name, instead of adding a key.
 */
export function setOwnKey<Value>(table: Record<string, Value>, key: string, value: Value): void {
  Object.defineProperty(table, key, { value, enumerable: true, writable: true, configurable: true });
}

/** Returns the table at a dotted path, creating the missing tables on the way. */
function openTable(root: TomlTable, path: string, lineNumber: number): TomlTable {
  let table = root;
  for (const rawPart of path.split(".")) {
    const part = rawPart.replaceAll('"', "");
    const existing = Object.hasOwn(table, part) ? (table[part] as TomlValue) : {};
    if (typeof existing !== "object" || Array.isArray(existing)) {
      throw new TomlError(lineNumber, `"${part}" is already a value, it cannot become a table.`);
    }
    setOwnKey(table, part, existing);
    table = existing;
  }
  return table;
}

/** Joins the lines of a list written on several lines into one line. */
function joinListLines(lines: string[]): { text: string; lineNumber: number }[] {
  const joined: { text: string; lineNumber: number }[] = [];
  let openList: { text: string; lineNumber: number } | undefined;
  for (const [index, rawLine] of lines.entries()) {
    const line = removeComment(rawLine).trim();
    if (openList !== undefined) {
      openList.text += ` ${line}`;
      openList = line.endsWith("]") ? undefined : openList;
      continue;
    }
    const entry = { text: line, lineNumber: index + 1 };
    joined.push(entry);
    openList = line.endsWith("[") || /=\s*\[[^\]]*$/u.test(line) ? entry : undefined;
  }
  return joined;
}

/** Reads one line of the file into the current table, and returns the table that the next lines fill. */
function readLine(root: TomlTable, current: TomlTable, text: string, lineNumber: number): TomlTable {
  const header = TABLE_HEADER.exec(text);
  if (header !== null) {
    return openTable(root, header[1] as string, lineNumber);
  }
  const keyValue = KEY_VALUE.exec(text);
  if (keyValue === null) {
    throw new TomlError(lineNumber, `"${text}" is neither a [table] nor a key = value line.`);
  }
  const key = (keyValue[1] as string).replaceAll('"', "");
  if (Object.hasOwn(current, key)) {
    throw new TomlError(lineNumber, `"${key}" is written twice in the same table, so the first one would be dropped. Keep one.`);
  }
  setOwnKey(current, key, readValue(keyValue[2] as string, lineNumber));
  return current;
}

/**
 * Reads the subset of TOML used by closedbox.toml: tables, dotted tables, quoted texts, booleans,
 * whole numbers and lists, with comments.
 */
export function parseToml(text: string): TomlTable {
  const root: TomlTable = {};
  let current = root;
  for (const { text: line, lineNumber } of joinListLines(text.split(/\r?\n/u))) {
    if (line === "") {
      continue;
    }
    current = readLine(root, current, line, lineNumber);
  }
  return root;
}
