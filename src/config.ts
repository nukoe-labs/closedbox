import { parseAllowRule, type AllowRule } from "./hosts.js";
import { GITHUB_HOSTS, REGISTRY_HOSTS, type AgentProfile, type SecretRule } from "./profiles.js";
import { parseToml, setOwnKey, type TomlTable, type TomlValue } from "./toml.js";

/** The name of the configuration file read at the root of the project. */
export const CONFIG_FILE = "closedbox.toml";

/** The files hidden from the agent by default, even inside the project folder. */
export const DEFAULT_MASKS = [".env", ".env.*", "*.pem", "*.key", "id_rsa*", "id_ed25519*", ".npmrc", ".pypirc", ".netrc", ".aws", ".ssh", ".docker", ".kube"];

/** The settings written in closedbox.toml. Every field is optional in the file. */
export interface FileConfig {
  allow: string[];
  github: boolean;
  mask: string[];
  scan: boolean;
  memory: string;
  secrets: Record<string, SecretRule>;
}

/** The settings used when the project has no closedbox.toml. */
export const DEFAULT_FILE_CONFIG: FileConfig = { allow: [], github: false, mask: [], scan: true, memory: "4g", secrets: {} };

/** Returns the table at a name, or an empty table when the file does not have it. */
function readTable(table: TomlTable, name: string): TomlTable {
  const value = table[name];
  if (value === undefined) {
    return {};
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new RangeError(`${CONFIG_FILE}: [${name}] must be a table.`);
  }
  return value;
}

/** Reads a list of texts, or returns the default when the key is missing. */
function readTextList(table: TomlTable, key: string, fallback: string[]): string[] {
  const value = table[key];
  if (value === undefined) {
    return fallback;
  }
  const isTextList = Array.isArray(value) && value.every(isText);
  if (!isTextList) {
    throw new RangeError(`${CONFIG_FILE}: ${key} must be a list of quoted texts.`);
  }
  return value as string[];
}

/** Tells whether a TOML value is a text. */
function isText(value: TomlValue): boolean {
  return typeof value === "string";
}

/** Reads a value of an expected type, or returns the default when the key is missing. */
function readScalar<T extends string | boolean>(table: TomlTable, key: string, fallback: T): T {
  const value = table[key];
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== typeof fallback) {
    throw new RangeError(`${CONFIG_FILE}: ${key} must be a ${typeof fallback}.`);
  }
  return value as T;
}

/** A memory limit as Docker and Podman read it: a number, with an optional unit b, k, m, g or t (4g, 512m, 1.5g). */
const MEMORY_LIMIT = /^(\d+(?:\.\d+)?)(?:b|[kmgt]b?)?$/iu;

/** Reads the memory limit of the box and refuses a value that the container runtime cannot read, or that means no limit. */
function readMemory(table: TomlTable): string {
  const memory = readScalar(table, "memory", DEFAULT_FILE_CONFIG.memory);
  const match = MEMORY_LIMIT.exec(memory);
  if (match === null || Number(match[1]) === 0) {
    throw new RangeError(`${CONFIG_FILE}: memory "${memory}" is not a limit: write a number above zero with an optional unit b, k, m, g or t, such as 4g or 512m.`);
  }
  return memory;
}

/** The characters of an HTTP header name (RFC 9110): a token, with no space, colon or line break. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u;

/** Reads the header of a secret rule in lower case, and refuses a text that no HTTP request can carry as a header name. */
function readHeaderName(name: string, header: string): string {
  if (!HEADER_NAME.test(header)) {
    throw new RangeError(`${CONFIG_FILE}: [secrets.${name}] header "${header}" is not an HTTP header name: write letters, digits and dashes only, such as authorization or x-api-key.`);
  }
  return header.toLowerCase();
}

/** The place of the secret in a template: the proxy writes the real value where this stands. */
const VALUE_PLACEHOLDER = "{value}";

/** Reads the template of a secret rule and refuses one that has no place for the secret, which would never be sent. */
function readTemplate(name: string, template: string): string {
  if (!template.includes(VALUE_PLACEHOLDER)) {
    throw new RangeError(`${CONFIG_FILE}: [secrets.${name}] template "${template}" has no ${VALUE_PLACEHOLDER}, so the secret would never be sent: write it where the secret goes, such as Bearer ${VALUE_PLACEHOLDER}.`);
  }
  return template;
}

/** Reads one [secrets.NAME] table into a secret rule. */
function readSecretRule(name: string, value: TomlValue): SecretRule {
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new RangeError(`${CONFIG_FILE}: [secrets.${name}] must be a table.`);
  }
  const host = readScalar(value, "host", "");
  if (host === "") {
    throw new RangeError(`${CONFIG_FILE}: [secrets.${name}] needs a host.`);
  }
  const header = readHeaderName(name, readScalar(value, "header", "authorization"));
  const template = readTemplate(name, readScalar(value, "template", "Bearer {value}"));
  return { host: parseAllowRule(host).host, header, template };
}

/** Reads every [secrets.NAME] table. */
function readSecrets(table: TomlTable): Record<string, SecretRule> {
  const secrets: Record<string, SecretRule> = {};
  for (const [name, value] of Object.entries(table)) {
    setOwnKey(secrets, name, readSecretRule(name, value));
  }
  return secrets;
}

/** The tables of closedbox.toml and the settings each one knows; the settings of a [secrets.NAME] table are listed apart. */
const KNOWN_SETTINGS: Record<string, string[]> = {
  network: ["allow", "github"],
  files: ["mask"],
  scan: ["wormsign"],
  container: ["memory"],
};

/** The settings of a [secrets.NAME] table. */
const SECRET_SETTINGS = ["host", "header", "template"];

/** Refuses a key that is not one of the known ones, so that a misspelled setting is never dropped without a word. */
function refuseUnknownKeys(table: TomlTable, knownKeys: string[], place: string): void {
  const unknownKey = Object.keys(table).find(isNotIn.bind(undefined, knownKeys));
  if (unknownKey !== undefined) {
    throw new RangeError(`${CONFIG_FILE}: ${place} has no setting called "${unknownKey}". Known: ${knownKeys.join(", ")}.`);
  }
}

/** Tells whether a key is missing from a list of keys. */
function isNotIn(keys: string[], key: string): boolean {
  return !keys.includes(key);
}

/** Refuses every table, key and secret setting that closedbox.toml does not know. */
function refuseUnknownSettings(root: TomlTable): void {
  refuseUnknownKeys(root, [...Object.keys(KNOWN_SETTINGS), "secrets"], "the file");
  for (const [name, keys] of Object.entries(KNOWN_SETTINGS)) {
    refuseUnknownKeys(readTable(root, name), keys, `[${name}]`);
  }
  for (const [name, rule] of Object.entries(readTable(root, "secrets"))) {
    if (typeof rule === "object" && !Array.isArray(rule)) {
      refuseUnknownKeys(rule, SECRET_SETTINGS, `[secrets.${name}]`);
    }
  }
}

/** Reads the text of closedbox.toml into a checked configuration. */
export function readFileConfig(text: string): FileConfig {
  const root = parseToml(text);
  refuseUnknownSettings(root);
  const network = readTable(root, "network");
  const files = readTable(root, "files");
  const scan = readTable(root, "scan");
  const container = readTable(root, "container");
  return {
    allow: readTextList(network, "allow", DEFAULT_FILE_CONFIG.allow),
    github: readScalar(network, "github", DEFAULT_FILE_CONFIG.github),
    mask: readTextList(files, "mask", DEFAULT_FILE_CONFIG.mask),
    scan: readScalar(scan, "wormsign", DEFAULT_FILE_CONFIG.scan),
    memory: readMemory(container),
    secrets: readSecrets(readTable(root, "secrets")),
  };
}

/** The settings of one session, built from the profile, the file and the command line. */
export interface SessionSettings {
  allowRules: AllowRule[];
  /** The secrets found on the computer, by environment variable name, with the rule that injects them. */
  secrets: Record<string, SecretRule>;
  masks: string[];
  scan: boolean;
  memory: string;
}

/** Keeps the secret rules whose environment variable is set on the computer. */
function keepPresentSecrets(rules: Record<string, SecretRule>, environment: NodeJS.ProcessEnv): Record<string, SecretRule> {
  const present: Record<string, SecretRule> = {};
  for (const [name, rule] of Object.entries(rules)) {
    const value = environment[name];
    if (value !== undefined && value !== "") {
      present[name] = rule;
    }
  }
  return present;
}

/** Lists the hosts allowed for a session, without duplicates, in a stable order. */
export function listAllowedHosts(profile: AgentProfile, config: FileConfig, extraHosts: string[]): string[] {
  const githubHosts = config.github ? GITHUB_HOSTS : [];
  const allHosts = [...profile.allow, ...REGISTRY_HOSTS, ...githubHosts, ...config.allow, ...extraHosts];
  return [...new Set(allHosts)];
}

/** Builds the settings of one session. */
export function resolveSettings(profile: AgentProfile, config: FileConfig, extraHosts: string[], environment: NodeJS.ProcessEnv): SessionSettings {
  const hosts = listAllowedHosts(profile, config, extraHosts);
  const secretRules = { ...config.secrets, ...profile.secrets };
  return {
    allowRules: hosts.map(parseAllowRule),
    secrets: keepPresentSecrets(secretRules, environment),
    masks: [...new Set([...DEFAULT_MASKS, ...config.mask])],
    scan: config.scan,
    memory: config.memory,
  };
}

/** Writes a list of texts as a TOML list, one item per line. */
function writeTomlList(items: string[]): string {
  const lines = items.map(quoteTomlItem);
  return `[\n${lines.join("\n")}\n]`;
}

/** Writes one list item as a quoted TOML text followed by a comma. */
function quoteTomlItem(item: string): string {
  return `  ${JSON.stringify(item)},`;
}

/** Writes a commented closedbox.toml that allows the given hosts on top of the agent profile. */
export function writeConfigText(extraHosts: string[], header: string): string {
  return `# ${header}
# Reference: https://github.com/nukoe-labs/closedbox#settings-optional

[network]
# Hosts allowed on top of the agent profile and the package registries.
allow = ${writeTomlList(extraHosts)}
# Set to true to allow git clone, git fetch and downloads from GitHub.
github = false

[files]
# Files and folders of the project hidden from the agent, on top of .env, keys and cloud credentials.
mask = []

[scan]
# Scan the project with wormsign before starting the agent.
wormsign = true
`;
}
