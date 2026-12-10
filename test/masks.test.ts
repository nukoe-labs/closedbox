import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findMaskedPaths, patternToRegExp } from "../src/masks.js";
import { DEFAULT_MASKS } from "../src/config.js";
import { makeTemporaryFolder } from "./helpers.js";

/** Checks that secrets are found at every depth and in every folder but node_modules and .git, folders included, and that links are skipped. */
function findsSecretFiles(): void {
  const project = makeTemporaryFolder("masks");
  mkdirSync(join(project, "app", "config", "deep", "deeper", "deepest"), { recursive: true });
  mkdirSync(join(project, "node_modules", "pkg"), { recursive: true });
  mkdirSync(join(project, ".aws"));
  writeFileSync(join(project, ".env"), "A=1");
  writeFileSync(join(project, "app", ".env.local"), "A=1");
  writeFileSync(join(project, "app", "config", "server.pem"), "key");
  writeFileSync(join(project, "app", "config", "deep", "deeper", "deepest", ".env"), "deep");
  mkdirSync(join(project, "vendor", "bundle"), { recursive: true });
  mkdirSync(join(project, "dist"));
  mkdirSync(join(project, ".git", "modules"), { recursive: true });
  writeFileSync(join(project, "vendor", "bundle", ".env"), "A=1");
  writeFileSync(join(project, "dist", "id_rsa"), "key");
  writeFileSync(join(project, ".git", "modules", ".env"), "skipped");
  writeFileSync(join(project, "node_modules", "pkg", ".env"), "skipped");
  writeFileSync(join(project, "README.md"), "# readme");
  symlinkSync(join(project, ".env"), join(project, "link.pem"));
  const found = findMaskedPaths(project, DEFAULT_MASKS);
  expect(found).toEqual(expect.arrayContaining([
    { path: ".env", isFolder: false },
    { path: ".aws", isFolder: true },
    { path: "app/.env.local", isFolder: false },
    { path: "app/config/server.pem", isFolder: false },
    { path: "app/config/deep/deeper/deepest/.env", isFolder: false },
    { path: "vendor/bundle/.env", isFolder: false },
    { path: "dist/id_rsa", isFolder: false },
  ]));
  expect(found).toHaveLength(7);
  expect(findMaskedPaths(join(project, "missing"), DEFAULT_MASKS)).toEqual([]);
}

/** Checks that a link named like a secret hides what it leads to inside the project, and is skipped when it leads elsewhere. */
function masksWhatASecretLinkLeadsTo(): void {
  const project = makeTemporaryFolder("masks-links");
  const outside = makeTemporaryFolder("masks-links-outside");
  mkdirSync(join(project, "config"));
  mkdirSync(join(project, "secrets", "aws"), { recursive: true });
  writeFileSync(join(project, "config", "production.env"), "TOKEN=abc");
  writeFileSync(join(project, "secrets", "aws", "credentials"), "key");
  writeFileSync(join(project, "notes.txt"), "not a secret");
  writeFileSync(join(outside, "key"), "outside");
  symlinkSync("config/production.env", join(project, ".env"));
  symlinkSync("secrets/aws", join(project, ".aws"));
  symlinkSync("../config/production.env", join(project, "secrets", "server.pem"));
  symlinkSync(join(outside, "key"), join(project, "id_rsa"));
  symlinkSync("missing.txt", join(project, ".env.local"));
  symlinkSync("notes.txt", join(project, "readme-link"));
  const found = findMaskedPaths(project, DEFAULT_MASKS);
  expect(found).toHaveLength(2);
  expect(found).toEqual(expect.arrayContaining([
    { path: "config/production.env", isFolder: false },
    { path: "secrets/aws", isFolder: true },
  ]));
}

/** Checks that a link named like a secret, which leads to a file that is named like a secret too, lists that file once. */
function listsALinkTargetOnce(): void {
  const project = makeTemporaryFolder("masks-links-twice");
  writeFileSync(join(project, ".env"), "A=1");
  symlinkSync(".env", join(project, "copy.pem"));
  expect(findMaskedPaths(project, DEFAULT_MASKS)).toEqual([{ path: ".env", isFolder: false }]);
}

/** Checks that a very deep tree of folders is searched to its end without recursion. */
function searchesAVeryDeepTree(): void {
  const project = makeTemporaryFolder("masks-deep");
  const levels = Array.from({ length: 300 }, returnLevel);
  mkdirSync(join(project, ...levels), { recursive: true });
  writeFileSync(join(project, ...levels, ".npmrc"), "token");
  expect(findMaskedPaths(project, DEFAULT_MASKS)).toEqual([{ path: `${levels.join("/")}/.npmrc`, isFolder: false }]);
}

/** Checks that an entry with a folder part is tested against the path, with or without ./ and a final slash. */
function findsMasksWrittenAsPaths(): void {
  const project = makeTemporaryFolder("masks-paths");
  mkdirSync(join(project, "config"));
  mkdirSync(join(project, "other", "config"), { recursive: true });
  mkdirSync(join(project, "secrets", "inner"), { recursive: true });
  writeFileSync(join(project, "config", "credentials.yml"), "a");
  writeFileSync(join(project, "config", "settings.yml"), "b");
  writeFileSync(join(project, "other", "config", "credentials.yml"), "c");
  writeFileSync(join(project, "credentials.yml"), "d");
  const found = findMaskedPaths(project, ["config/credentials.yml", "./secrets/", "other/config/*.yml"]);
  expect(found).toEqual(expect.arrayContaining([
    { path: "config/credentials.yml", isFolder: false },
    { path: "secrets", isFolder: true },
    { path: "other/config/credentials.yml", isFolder: false },
  ]));
  expect(found).toHaveLength(3);
  expect(findMaskedPaths(project, ["credentials.yml"])).toHaveLength(3);
}

/** Checks that a secret is hidden whatever the case of its name, at the root and in a folder, and that other names are left alone. */
function findsSecretFilesWhateverTheCase(): void {
  const project = makeTemporaryFolder("masks-case");
  mkdirSync(join(project, "app"));
  writeFileSync(join(project, "UPPER.PEM"), "key");
  writeFileSync(join(project, "api.KEY"), "key");
  writeFileSync(join(project, "app", "Mixed.Key"), "key");
  writeFileSync(join(project, "README.md"), "# readme");
  const found = findMaskedPaths(project, DEFAULT_MASKS);
  expect(found).toEqual(expect.arrayContaining([
    { path: "UPPER.PEM", isFolder: false },
    { path: "api.KEY", isFolder: false },
    { path: "app/Mixed.Key", isFolder: false },
  ]));
  expect(found).toHaveLength(3);
}

/** Checks that a secret is hidden when its name holds a line break, which a star must cover like any other character. */
function findsSecretFilesWithALineBreak(): void {
  const project = makeTemporaryFolder("masks-line-break");
  writeFileSync(join(project, "server\n.pem"), "key");
  writeFileSync(join(project, "id_rsa\n"), "key");
  writeFileSync(join(project, ".env.a\nb"), "A=1");
  writeFileSync(join(project, "README.md"), "# readme");
  const found = findMaskedPaths(project, DEFAULT_MASKS);
  expect(found).toEqual(expect.arrayContaining([
    { path: "server\n.pem", isFolder: false },
    { path: "id_rsa\n", isFolder: false },
    { path: ".env.a\nb", isFolder: false },
  ]));
  expect(found).toHaveLength(3);
  expect(patternToRegExp("*.pem").test("a\nb.pem")).toBe(true);
}

/** Gives the name of one level of the deep tree. */
function returnLevel(): string {
  return "d";
}

/** Checks the conversion of patterns. */
function convertsPatterns(): void {
  expect(patternToRegExp(".env.*").test(".env.local")).toBe(true);
  expect(patternToRegExp(".env.*").test("xenv.local")).toBe(false);
  expect(patternToRegExp("id_rsa*").test("id_rsa.pub")).toBe(true);
  expect(patternToRegExp("*.pem").test("SERVER.PEM")).toBe(true);
  expect(patternToRegExp(".env.*").test(".ENV.Local")).toBe(true);
  expect(patternToRegExp("*.pem").test("server.pem.bak")).toBe(false);
}

/** Checks that a leading slash anchors an entry to the project folder, as in a .gitignore, instead of matching nothing. */
function anchorsAMaskWithALeadingSlash(): void {
  const project = makeTemporaryFolder("masks-slash");
  mkdirSync(join(project, "config"));
  mkdirSync(join(project, "secrets"));
  mkdirSync(join(project, "app", "secrets"), { recursive: true });
  writeFileSync(join(project, "config", "credentials.yml"), "a");
  writeFileSync(join(project, "app", "secrets", "key"), "b");
  const found = findMaskedPaths(project, ["/config/credentials.yml", "/secrets/", "//app/secrets"]);
  expect(found).toEqual(expect.arrayContaining([
    { path: "config/credentials.yml", isFolder: false },
    { path: "secrets", isFolder: true },
    { path: "app/secrets", isFolder: true },
  ]));
  expect(found).toHaveLength(3);
  expect(findMaskedPaths(project, ["/credentials.yml"])).toEqual([]);
}

describe("masks", describeMasks);

/** Groups the mask tests. */
function describeMasks(): void {
  it("finds secret files", findsSecretFiles);
  it("finds secret files whatever the case of their name", findsSecretFilesWhateverTheCase);
  it("hides what a link named like a secret leads to inside the project", masksWhatASecretLinkLeadsTo);
  it("finds secret files whose name holds a line break", findsSecretFilesWithALineBreak);
  it("lists the target of a link once when it is named like a secret too", listsALinkTargetOnce);
  it("searches a very deep tree", searchesAVeryDeepTree);
  it("finds masks written as paths", findsMasksWrittenAsPaths);
  it("anchors a mask with a leading slash to the project folder", anchorsAMaskWithALeadingSlash);
  it("converts patterns", convertsPatterns);
}
