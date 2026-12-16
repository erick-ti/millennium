import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The allow-* settings in .npmrc refuse git, URL, file and directory sources
// on a fresh install, but `npm ci` still links a directory dependency that is
// already recorded in the lockfile, and a Linux runner never evaluates the
// install hooks of macOS-only packages. These checks run in CI and are the
// gate for lockfile changes.

type LockEntry = {
  name?: string;
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  inBundle?: boolean;
  bundleDependencies?: boolean | string[];
  hasInstallScript?: boolean;
};
type Lockfile = {
  lockfileVersion?: number;
  packages?: Record<string, LockEntry>;
};

const FRONTEND = join(import.meta.dirname, "..");
const REGISTRY = "https://registry.npmjs.org/";
// Complete base64 digests for the integrity algorithms npm records. Packages
// published before the registry recorded sha512 hashes only have sha1.
const DIGESTS = new Map<string, RegExp>([
  ["sha1", /^[A-Za-z0-9+/]{27}=$/],
  ["sha256", /^[A-Za-z0-9+/]{43}=$/],
  ["sha384", /^[A-Za-z0-9+/]{64}$/],
  ["sha512", /^[A-Za-z0-9+/]{86}==$/],
]);

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(join(FRONTEND, file), "utf8"));
}

// Every space-separated integrity token must carry a complete digest.
function completeIntegrity(value: string | undefined): boolean {
  const tokens = (value ?? "").split(" ").filter((token) => token !== "");
  return (
    tokens.length > 0 &&
    tokens.every((token) => {
      const cut = token.indexOf("-");
      const digest = DIGESTS.get(token.slice(0, cut));
      return digest?.test(token.slice(cut + 1)) === true;
    })
  );
}

function fromRegistry(entry: LockEntry): boolean {
  return (
    entry.link !== true &&
    entry.resolved?.startsWith(REGISTRY) === true &&
    completeIntegrity(entry.integrity)
  );
}

// A bundled entry ships inside the tarball of the nearest enclosing package
// that is not itself bundled, so that package must declare bundleDependencies
// and come from the registry with a hash.
function isBundled(
  path: string,
  entry: LockEntry,
  packages: Record<string, LockEntry>,
): boolean {
  if (!entry.inBundle || entry.resolved !== undefined || entry.link) {
    return false;
  }
  let parentPath = path;
  for (;;) {
    const cut = parentPath.lastIndexOf("/node_modules/");
    if (cut < 0) return false;
    parentPath = parentPath.slice(0, cut);
    const parent = packages[parentPath];
    if (parent === undefined) return false;
    if (!parent.inBundle) {
      const bundles = parent.bundleDependencies;
      const declares =
        bundles === true || (Array.isArray(bundles) && bundles.length > 0);
      return declares && fromRegistry(parent);
    }
  }
}

function nonRegistryEntries(lock: Lockfile): string[] {
  const packages = lock.packages ?? {};
  return Object.entries(packages)
    .filter(([path]) => path !== "")
    .filter(
      ([path, entry]) =>
        !fromRegistry(entry) && !isBundled(path, entry, packages),
    )
    .map(([path]) => path);
}

// Every package with an install script needs an exact-version allowScripts
// decision, even when this runner's platform would skip installing it.
function undecidedHooks(
  lock: Lockfile,
  allowScripts: Record<string, unknown>,
): string[] {
  return Object.entries(lock.packages ?? {})
    .filter(([path, entry]) => path !== "" && entry.hasInstallScript === true)
    .map(([path, entry]) => {
      const marker = "node_modules/";
      const name =
        entry.name ?? path.slice(path.lastIndexOf(marker) + marker.length);
      return `${name}@${entry.version}`;
    })
    .filter((id) => typeof allowScripts[id] !== "boolean");
}

describe("frontend lockfile sources", () => {
  it("has no npm-shrinkwrap.json, which npm would install from instead", () => {
    expect(existsSync(join(FRONTEND, "npm-shrinkwrap.json"))).toBe(false);
  });

  it("resolves every locked package from the npm registry", () => {
    const lock = readJson("package-lock.json") as Lockfile;
    const entries = Object.keys(lock.packages ?? {}).filter((p) => p !== "");

    expect(lock.lockfileVersion).toBe(3);
    expect(entries.length).toBeGreaterThan(0);
    expect(nonRegistryEntries(lock)).toEqual([]);
  });

  it("has an exact-version allowScripts decision for every install hook", () => {
    const lock = readJson("package-lock.json") as Lockfile;
    const manifest = readJson("package.json") as {
      allowScripts?: Record<string, unknown>;
    };

    expect(undecidedHooks(lock, manifest.allowScripts ?? {})).toEqual([]);
  });

  it("flags each non-registry entry shape npm writes", () => {
    // The link, git, URL and file entries are the shapes npm 11.21.3 wrote
    // for those sources (paths shortened). The registry entry and the real
    // bundler with one of its bundled children must pass.
    const bundler = "node_modules/@tailwindcss/oxide-wasm32-wasi";
    const lock: Lockfile = {
      packages: {
        "": { version: "1.0.0" },
        "node_modules/clsx": {
          version: "2.1.1",
          resolved: "https://registry.npmjs.org/clsx/-/clsx-2.1.1.tgz",
          integrity:
            "sha512-eYm0QWBtUrBWZWG0d386OGAw16Z995PiOVo2B7bjWSbHedGl5e0ZWaq65kOGgUSNesEIDkB9ISbTg/JK9dhCZA==",
        },
        [bundler]: {
          version: "4.3.3",
          resolved:
            "https://registry.npmjs.org/@tailwindcss/oxide-wasm32-wasi/-/oxide-wasm32-wasi-4.3.3.tgz",
          integrity:
            "sha512-jx1+rPhY/5Ympkktd656HBWEBLxP7dH06losBLjjf5vgCODXvi9KhtftWcMIwTFIDqBr7cRnQkdLnAG+IOlGvQ==",
          bundleDependencies: ["tslib"],
        },
        [`${bundler}/node_modules/tslib`]: { version: "2.8.1", inBundle: true },
        "node_modules/forged": { version: "1.0.0", inBundle: true },
        "node_modules/clsx/node_modules/unbundled": {
          version: "1.0.0",
          inBundle: true,
        },
        "node_modules/emptybundler": {
          version: "1.0.0",
          resolved:
            "https://registry.npmjs.org/emptybundler/-/emptybundler-1.0.0.tgz",
          integrity:
            "sha512-eYm0QWBtUrBWZWG0d386OGAw16Z995PiOVo2B7bjWSbHedGl5e0ZWaq65kOGgUSNesEIDkB9ISbTg/JK9dhCZA==",
          bundleDependencies: [],
        },
        "node_modules/emptybundler/node_modules/child": {
          version: "1.0.0",
          inBundle: true,
        },
        dirpkg: { version: "1.0.0" },
        "node_modules/dirpkg": { resolved: "dirpkg", link: true },
        "node_modules/gitpkg": {
          version: "1.0.0",
          resolved:
            "git+file:///tmp/gitpkg#39e7e297c001629e6467cddf4be3ad1f54d8581e",
        },
        "node_modules/remotepkg": {
          version: "1.0.0",
          resolved: "http://127.0.0.1:54807/remote/remotepkg-1.0.0.tgz",
          integrity:
            "sha512-h8OhWfxDxfJ1A/7tednne1N9AKlrr1VYH9EGmcQNCRLBkwBZR6xyQjnt8R5kXR1TsMr6WOfySktOejVUqA5inQ==",
        },
        "node_modules/filepkg": {
          version: "1.0.0",
          resolved: "file:dirpkg-1.0.0.tgz",
          integrity:
            "sha512-YqeUcRcWf/aHNGnntWezyQn3o1mN7tcN0CWjm90NWObexC4bgw1SJE6hpeTWeDbVkx5x2EVZ7eoW/EI1L1Oqpg==",
        },
        "node_modules/lookalike": {
          version: "1.0.0",
          resolved:
            "https://registry.npmjs.org.example.com/lookalike/-/lookalike-1.0.0.tgz",
          integrity:
            "sha512-eYm0QWBtUrBWZWG0d386OGAw16Z995PiOVo2B7bjWSbHedGl5e0ZWaq65kOGgUSNesEIDkB9ISbTg/JK9dhCZA==",
        },
        "node_modules/nohash": {
          version: "1.0.0",
          resolved: "https://registry.npmjs.org/nohash/-/nohash-1.0.0.tgz",
        },
        "node_modules/emptyhash": {
          version: "1.0.0",
          resolved: "https://registry.npmjs.org/emptyhash/-/emptyhash-1.0.0.tgz",
          integrity: "sha512-",
        },
        "node_modules/shorthash": {
          version: "1.0.0",
          resolved: "https://registry.npmjs.org/shorthash/-/shorthash-1.0.0.tgz",
          integrity: "sha512-eYm0QWBtUrBWZWG0d386OGAw16Z995Pi",
        },
        "node_modules/md5hash": {
          version: "1.0.0",
          resolved: "https://registry.npmjs.org/md5hash/-/md5hash-1.0.0.tgz",
          integrity: "md5-1B2M2Y8AsgTpgAmY7PhCfg==",
        },
        // Old packages carry only a sha1 hash; other complete hashes pass too.
        "node_modules/oldpkg": {
          version: "1.0.0",
          resolved: "https://registry.npmjs.org/oldpkg/-/oldpkg-1.0.0.tgz",
          integrity: "sha1-iZxA47rO4eti6fBh2y3mAYLI4fE=",
        },
        "node_modules/sha384pkg": {
          version: "1.0.0",
          resolved: "https://registry.npmjs.org/sha384pkg/-/sha384pkg-1.0.0.tgz",
          integrity:
            "sha384-yJZ8ehtPu93P7j0m3Mb8WXPhpyLDQ5o9SA7kJ4jZxXTeiUNmRLc4i4gzhsiArS8Z",
        },
      },
    };

    expect(nonRegistryEntries(lock)).toEqual([
      "node_modules/forged",
      "node_modules/clsx/node_modules/unbundled",
      "node_modules/emptybundler/node_modules/child",
      "dirpkg",
      "node_modules/dirpkg",
      "node_modules/gitpkg",
      "node_modules/remotepkg",
      "node_modules/filepkg",
      "node_modules/lookalike",
      "node_modules/nohash",
      "node_modules/emptyhash",
      "node_modules/shorthash",
      "node_modules/md5hash",
    ]);
  });

  it("flags an install hook without an exact-version decision", () => {
    const lock: Lockfile = {
      packages: {
        "": { version: "1.0.0" },
        "node_modules/fsevents": { version: "2.3.3", hasInstallScript: true },
        "node_modules/@scope/hooked": {
          version: "1.0.1",
          hasInstallScript: true,
        },
        "node_modules/plain": { version: "1.0.0" },
      },
    };
    const allowScripts = {
      npm: false,
      "fsevents@2.3.3": false,
      "@scope/hooked@1.0.0": true,
    };

    expect(undecidedHooks(lock, allowScripts)).toEqual(["@scope/hooked@1.0.1"]);
  });
});
