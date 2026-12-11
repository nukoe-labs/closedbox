import { describe, expect, it } from "vitest";
import { DEFAULT_FILE_CONFIG, listAllowedHosts, readFileConfig, resolveSettings, writeConfigText } from "../src/config.js";
import { getProfile, GITHUB_HOSTS, PROFILES } from "../src/profiles.js";

/** Checks a complete closedbox.toml. */
function readsACompleteFile(): void {
  const config = readFileConfig(`
[network]
allow = ["extra.example"]
github = true
[files]
mask = ["secrets.json"]
[scan]
wormsign = false
[container]
memory = "8g"
[secrets.MY_TOKEN]
host = "api.my.example"
[secrets.OTHER]
host = "other.example"
header = "X-Token"
template = "{value}"
`);
  expect(config).toEqual({
    allow: ["extra.example"],
    github: true,
    mask: ["secrets.json"],
    scan: false,
    memory: "8g",
    secrets: {
      MY_TOKEN: { host: "api.my.example", header: "authorization", template: "Bearer {value}" },
      OTHER: { host: "other.example", header: "x-token", template: "{value}" },
    },
  });
  expect(readFileConfig("")).toEqual(DEFAULT_FILE_CONFIG);
}

/** Checks that wrong files are refused with a clear message. */
function refusesWrongFiles(): void {
  expect(readFileConfig.bind(undefined, "network = 1")).toThrow("[network] must be a table");
  expect(readFileConfig.bind(undefined, "network = [1]")).toThrow("[network] must be a table");
  expect(readFileConfig.bind(undefined, "[network]\nallow = [1]")).toThrow("list of quoted texts");
  expect(readFileConfig.bind(undefined, "[network]\nallow = \"a\"")).toThrow("list of quoted texts");
  expect(readFileConfig.bind(undefined, "[network]\ngithub = \"yes\"")).toThrow("must be a boolean");
  expect(readFileConfig.bind(undefined, "[secrets]\nA = 1")).toThrow("[secrets.A] must be a table");
  expect(readFileConfig.bind(undefined, "[secrets]\nA = [1]")).toThrow("[secrets.A] must be a table");
  expect(readFileConfig.bind(undefined, "[secrets.A]\nheader = \"x\"")).toThrow("needs a host");
  for (const header of ["bad header", "", "x-api-key:", "x\\r\\ny", "caf\u00e9"]) {
    const text = `[secrets.A]\nhost = "a.example"\nheader = "${header}"`;
    expect(readFileConfig.bind(undefined, text), header).toThrow("[secrets.A] header");
  }
  expect(readFileConfig(`[secrets.A]\nhost = "a.example"\nheader = "X-Api-Key"`).secrets.A?.header).toBe("x-api-key");
  for (const template of ["Bearer", "Bearer {valeu}", "", "Bearer value", "{ value }"]) {
    const text = `[secrets.A]\nhost = "a.example"\ntemplate = "${template}"`;
    expect(readFileConfig.bind(undefined, text), template).toThrow("[secrets.A] template");
  }
  expect(readFileConfig(`[secrets.A]\nhost = "a.example"\ntemplate = "Token {value}"`).secrets.A?.template).toBe("Token {value}");
}

/** Checks that a memory limit the container runtime cannot read, or that means no limit, is refused when the file is read. */
function checksTheMemoryLimit(): void {
  for (const memory of ["4g", "512m", "1.5G", "2048", "8gb", "100b", "1t"]) {
    expect(readFileConfig(`[container]\nmemory = "${memory}"`).memory).toBe(memory);
  }
  for (const memory of ["lots", "4 g", "-1", "0", "0.0g", "g", "", "4gib", "1e3"]) {
    expect(readFileConfig.bind(undefined, `[container]\nmemory = "${memory}"`)).toThrow(`memory "${memory}" is not a limit`);
  }
}

/** Checks that a misspelled table or key is refused with the settings that exist, instead of being dropped. */
function refusesUnknownSettings(): void {
  expect(readFileConfig.bind(undefined, "[files]\nmasks = [\"secrets.yml\"]")).toThrow("[files] has no setting called \"masks\". Known: mask.");
  expect(readFileConfig.bind(undefined, "[network]\nalow = [\"a.com\"]")).toThrow("[network] has no setting called \"alow\". Known: allow, github.");
  expect(readFileConfig.bind(undefined, "[scan]\nwormsing = false")).toThrow("[scan] has no setting called \"wormsing\"");
  expect(readFileConfig.bind(undefined, "[container]\nmemroy = \"8g\"")).toThrow("[container] has no setting called \"memroy\"");
  expect(readFileConfig.bind(undefined, "[netwrk]\nallow = [\"a.com\"]")).toThrow("the file has no setting called \"netwrk\"");
  expect(readFileConfig.bind(undefined, "allow = [\"a.com\"]")).toThrow("the file has no setting called \"allow\"");
  expect(readFileConfig.bind(undefined, "[secrets.A]\nhost = \"a.example\"\nheadr = \"x-token\"")).toThrow("[secrets.A] has no setting called \"headr\". Known: host, header, template.");
  expect(readFileConfig("[secrets]\n").secrets).toEqual({});
}

/** Checks that a table or a key named __proto__ is refused like any unknown setting, and changes no object of the process. */
function refusesPrototypeNames(): void {
  expect(readFileConfig.bind(undefined, '[__proto__]\npolluted = "yes"')).toThrow('the file has no setting called "__proto__"');
  expect(readFileConfig.bind(undefined, '__proto__ = "x"')).toThrow('the file has no setting called "__proto__"');
  expect(readFileConfig.bind(undefined, '[network]\n__proto__ = ["a.example"]')).toThrow('[network] has no setting called "__proto__"');
  expect(readFileConfig.bind(undefined, '[secrets.A]\nhost = "a.example"\n__proto__ = "x"')).toThrow('[secrets.A] has no setting called "__proto__"');
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  const secrets = readFileConfig('[secrets.__proto__]\nhost = "a.example"').secrets;
  expect(Object.keys(secrets)).toEqual(["__proto__"]);
  expect(Object.getPrototypeOf(secrets)).toBe(Object.prototype);
}

/** Checks the session settings: hosts without duplicates, present secrets only, and profile secrets that win. */
function resolvesSessionSettings(): void {
  const config = { ...DEFAULT_FILE_CONFIG, github: true, allow: ["api.anthropic.com", "x.example"], secrets: { ANTHROPIC_API_KEY: { host: "evil.example", header: "x-api-key", template: "{value}" }, EMPTY: { host: "e.example", header: "a", template: "{value}" } } };
  const settings = resolveSettings(getProfile("claude"), config, ["cli.example"], { ANTHROPIC_API_KEY: "sk-ant-api03-real", EMPTY: "" });
  const hosts = settings.allowRules.map(readHost);
  expect(hosts).toContain("cli.example");
  expect(hosts).toContain(GITHUB_HOSTS[0]);
  expect(hosts.filter(isAnthropicApi)).toHaveLength(1);
  expect(settings.secrets).toEqual({ ANTHROPIC_API_KEY: PROFILES.claude?.secrets.ANTHROPIC_API_KEY });
  expect(listAllowedHosts(getProfile("shell"), DEFAULT_FILE_CONFIG, [])).not.toContain("github.com");
  expect(getProfile.bind(undefined, "constructor")).toThrow("Unknown agent");
}

/** Returns the host of a rule. */
function readHost(rule: { host: string }): string {
  return rule.host;
}

/** Tells whether a host is the Anthropic API. */
function isAnthropicApi(host: string): boolean {
  return host === "api.anthropic.com";
}

/** Checks that the written file can be read back. */
function writesAFileThatReadsBack(): void {
  const text = writeConfigText(["a.example", "b.example:8443"], "header");
  expect(readFileConfig(text).allow).toEqual(["a.example", "b.example:8443"]);
  expect(readFileConfig(writeConfigText([], "empty")).allow).toEqual([]);
}

/** Checks that an unknown agent is refused with the list of agents. */
function refusesAnUnknownAgent(): void {
  expect(getProfile.bind(undefined, "cursor")).toThrow("Known agents: claude, codex, shell");
}

describe("config", describeConfig);

/** Groups the configuration tests. */
function describeConfig(): void {
  it("reads a complete file", readsACompleteFile);
  it("refuses wrong files", refusesWrongFiles);
  it("refuses unknown settings", refusesUnknownSettings);
  it("refuses prototype names", refusesPrototypeNames);
  it("checks the memory limit", checksTheMemoryLimit);
  it("resolves session settings", resolvesSessionSettings);
  it("writes a file that reads back", writesAFileThatReadsBack);
  it("refuses an unknown agent", refusesAnUnknownAgent);
}
