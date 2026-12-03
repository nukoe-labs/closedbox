import { describe, expect, it } from "vitest";
import { parseToml, readValue, TomlError } from "../src/toml.js";

/** Checks tables, dotted tables, every value type, comments and lists on several lines. */
function readsTheSupportedSubset(): void {
  const text = [
    "# comment",
    'name = "a # not a comment" # comment',
    "literal = 'raw\\text'",
    "enabled = true",
    "disabled = false",
    "count = -12",
    "[network]",
    'allow = ["a.example", "b.example",]',
    "multi = [",
    '  "c.example", # first',
    '  "d.example",',
    "]",
    '[secrets."MY_KEY"]',
    'host = "api.example"',
    '"quoted key" = "value"',
  ].join("\n");
  expect(parseToml(text)).toEqual({
    name: "a # not a comment",
    literal: "raw\\text",
    enabled: true,
    disabled: false,
    count: -12,
    network: { allow: ["a.example", "b.example"], multi: ["c.example", "d.example"] },
    secrets: { MY_KEY: { host: "api.example", "quoted key": "value" } },
  });
}

/** Checks quotes inside texts and escaped quotes. */
function keepsQuotesInsideTexts(): void {
  expect(readValue('"say \\"hi\\" #1"', 1)).toBe('say "hi" #1');
  expect(parseToml("a = [\"x, y\", 'z']")).toEqual({ a: ["x, y", "z"] });
  expect(parseToml("a = \"it's\" # c")).toEqual({ a: "it's" });
  expect(parseToml("a = ['say \"x\"', \"y\"]")).toEqual({ a: ['say "x"', "y"] });
}

/** Checks that a quote after an even number of backslashes closes the text, and after an odd number does not. */
function readsTextsThatEndWithABackslash(): void {
  expect(parseToml('x = "C:\\\\" # comment')).toEqual({ x: "C:\\" });
  expect(parseToml('x = ["a\\\\", "b"]')).toEqual({ x: ["a\\", "b"] });
  expect(parseToml("x = 'C:\\' # comment")).toEqual({ x: "C:\\" });
  expect(parseToml("x = ['a\\', 'b']")).toEqual({ x: ["a\\", "b"] });
  expect(parseToml('x = "a\\\\\\" # c" # comment')).toEqual({ x: 'a\\" # c' });
  expect(parseToml('x = "a\\" # c"')).toEqual({ x: 'a" # c' });
}

/** Checks that wrong lines are refused with their line number. */
function refusesWrongLines(): void {
  expect(parseToml.bind(undefined, "\nnot a line")).toThrow("line 2");
  expect(parseToml.bind(undefined, "a = 1.5")).toThrow(TomlError);
  expect(parseToml.bind(undefined, 'a = "open')).toThrow("is not closed");
  expect(parseToml.bind(undefined, "a = 1\n[a]")).toThrow("already a value");
  expect(parseToml.bind(undefined, "a = [1]\n[a.b]")).toThrow("already a value");
}

/** Checks that a key written twice in one table is refused with the line of the second one, and that the same key in two tables is fine. */
function refusesAKeyWrittenTwice(): void {
  expect(parseToml.bind(undefined, 'mask = ["a"]\n\nmask = ["b"]')).toThrow('line 3: "mask" is written twice');
  expect(parseToml.bind(undefined, '[files]\nmask = ["a"]\n[x]\n[files]\nmask = ["b"]')).toThrow("line 5");
  expect(parseToml.bind(undefined, '"a" = 1\na = 2')).toThrow("written twice");
  expect(parseToml('[files]\nmask = ["a"]\n[network]\nmask = ["b"]')).toEqual({ files: { mask: ["a"] }, network: { mask: ["b"] } });
}

describe("toml", describeToml);

/** Checks that a table or a key named like a property of every object stays an ordinary key of the file. */
function keepsPrototypeNamesAsOrdinaryKeys(): void {
  const tables = parseToml('[__proto__]\npolluted = "yes"\n[network.__proto__]\nalso = "yes"');
  expect(Object.keys(tables)).toEqual(["__proto__", "network"]);
  expect(Object.getOwnPropertyDescriptor(tables, "__proto__")?.value).toEqual({ polluted: "yes" });
  expect(Object.keys(Object.getOwnPropertyDescriptor(tables, "network")?.value as object)).toEqual(["__proto__"]);
  expect(Object.getPrototypeOf(tables)).toBe(Object.prototype);
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  expect(({} as Record<string, unknown>).also).toBeUndefined();
  expect(Object.keys(parseToml('__proto__ = "x"\nconstructor = 1'))).toEqual(["__proto__", "constructor"]);
  expect(parseToml.bind(undefined, '__proto__ = "x"\n__proto__ = "y"')).toThrow('"__proto__" is written twice');
  expect(parseToml.bind(undefined, '__proto__ = 1\n[__proto__]')).toThrow("already a value");
}

/** Groups the TOML tests. */
function describeToml(): void {
  it("reads the supported subset", readsTheSupportedSubset);
  it("keeps quotes inside texts", keepsQuotesInsideTexts);
  it("reads texts that end with a backslash", readsTextsThatEndWithABackslash);
  it("refuses wrong lines", refusesWrongLines);
  it("refuses a key written twice", refusesAKeyWrittenTwice);
  it("keeps prototype names as ordinary keys", keepsPrototypeNamesAsOrdinaryKeys);
}
