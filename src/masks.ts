import { readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { join, relative, sep } from "node:path";

/** One file or folder of the project hidden from the agent. */
export interface MaskedPath {
  /** The path relative to the project folder, with forward slashes. */
  path: string;
  isFolder: boolean;
}

/** The folders never searched: they hold downloaded packages and repository data, not secrets kept by hand. */
const SKIPPED_FOLDERS = new Set(["node_modules", ".git"]);

/** One compiled mask pattern, and whether it is tested against the path of an entry or against its name only. */
interface MaskPattern {
  expression: RegExp;
  usesPath: boolean;
}

/** Turns a pattern with * into a regular expression that matches a whole file name, whatever the case of its letters and even when it holds a line break. */
export function patternToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/gu, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`, "isu");
}

/**
 * Compiles one mask entry. An entry with a folder part (config/credentials.yml, secrets/) is tested against the path
 * from the project folder, without a leading ./ or / and a final slash; a leading / also keeps a single name at the root.
 * Any other entry is tested against the name, at any depth.
 */
function compileMaskPattern(entry: string): MaskPattern {
  const withoutDot = entry.replace(/^\.\//u, "");
  const trimmed = withoutDot.replace(/^\/+/u, "").replace(/\/+$/u, "");
  const usesPath = withoutDot.startsWith("/") || trimmed.includes("/");
  return { expression: patternToRegExp(trimmed), usesPath };
}

/** Reads the entries of a folder, or nothing when it cannot be read. */
function readEntries(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Tells whether an entry, by its name or by its path, matches one of the patterns. */
function matchesAny(patterns: MaskPattern[], name: string, relativePath: string): boolean {
  return patterns.some(testEntry.bind(undefined, name, relativePath));
}

/** Tests the name and the path of an entry against one pattern. */
function testEntry(name: string, relativePath: string, pattern: MaskPattern): boolean {
  return pattern.expression.test(pattern.usesPath ? relativePath : name);
}

/** What one search of a project folder works with: the compiled patterns, the paths found so far and the folder searched. */
interface MaskSearch {
  patterns: MaskPattern[];
  found: MaskedPath[];
  projectFolder: string;
}

/** Returns what a link leads to, as a masked path, when that is a file or folder inside the project, and undefined otherwise. */
function resolveLinkInsideProject(projectFolder: string, relativePath: string): MaskedPath | undefined {
  try {
    const root = realpathSync(projectFolder);
    const target = realpathSync(join(projectFolder, relativePath));
    if (!target.startsWith(root + sep)) {
      return undefined;
    }
    return { path: relative(root, target).split(sep).join("/"), isFolder: statSync(target).isDirectory() };
  } catch {
    return undefined;
  }
}

/**
 * Records what a link named like a secret leads to. The project folder is mounted in the container, so a relative link
 * to a file of the project works there and the agent reads the secret through it; a link to anywhere else leads nowhere.
 */
function recordLinkTarget(search: MaskSearch, name: string, relativePath: string): void {
  const target = matchesAny(search.patterns, name, relativePath) ? resolveLinkInsideProject(search.projectFolder, relativePath) : undefined;
  if (target !== undefined) {
    search.found.push(target);
  }
}

/**
 * Looks at one entry: records it when it matches, or returns the path of the folder to search next when it is a folder.
 * A symbolic link is not searched or masked itself: when its name matches, what it leads to inside the project is masked.
 */
function visitEntry(search: MaskSearch, relativeFolder: string, entry: Dirent): string | undefined {
  const relativePath = relativeFolder === "" ? entry.name : `${relativeFolder}/${entry.name}`;
  if (entry.isSymbolicLink()) {
    recordLinkTarget(search, entry.name, relativePath);
    return undefined;
  }
  const isFolder = entry.isDirectory();
  if (matchesAny(search.patterns, entry.name, relativePath)) {
    search.found.push({ path: relativePath, isFolder });
    return undefined;
  }
  return isFolder && !SKIPPED_FOLDERS.has(entry.name) ? relativePath : undefined;
}

/** Searches the entries of one folder, records the matching ones and returns the folders to search next. */
function searchFolder(search: MaskSearch, relativeFolder: string): string[] {
  const entries = readEntries(join(search.projectFolder, relativeFolder));
  const nextFolders = entries.map(visitEntry.bind(undefined, search, relativeFolder));
  return nextFolders.filter(isFolderPath);
}

/** Tells whether a visit returned the path of a folder to search. */
function isFolderPath(path: string | undefined): path is string {
  return path !== undefined;
}

/** Lists each masked path once, in the order it was found: a link and its target can both be named like a secret. */
function removeDuplicatePaths(found: MaskedPath[]): MaskedPath[] {
  const seen = new Set<string>();
  return found.filter(keepFirstOfPath.bind(undefined, seen));
}

/** Tells whether a masked path has not been seen yet, and remembers it. */
function keepFirstOfPath(seen: Set<string>, masked: MaskedPath): boolean {
  const isNew = !seen.has(masked.path);
  seen.add(masked.path);
  return isNew;
}

/**
 * Finds the files and folders of the project whose name matches one of the mask patterns, at any depth: a secret kept
 * in a deep folder is as readable as one at the root. The folders are searched one after the other, without recursion,
 * so that a planted tree of nested folders cannot overflow the stack. Symbolic links are not followed, but the target of one named like a secret is masked.
 */
export function findMaskedPaths(projectFolder: string, patterns: string[]): MaskedPath[] {
  const search: MaskSearch = { patterns: patterns.map(compileMaskPattern), found: [], projectFolder };
  const foldersToSearch = [""];
  for (const relativeFolder of foldersToSearch) {
    foldersToSearch.push(...searchFolder(search, relativeFolder));
  }
  return removeDuplicatePaths(search.found);
}
