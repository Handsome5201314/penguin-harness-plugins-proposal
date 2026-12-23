/**
 * Build: node build/build.mjs <harness-os-runtime-version-dir>
 * Uses the runtime's own TypeScript, esbuild and penguin-kit; no npm install, no network.
 * Writes dist/ and ifaces.json. Adapted from dev/overseas-mac-connect/build/build.mjs.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, "..");
const rtArg = process.argv[2] ?? process.env.PENGUIN_RUNTIME_DIR ?? "";
const rt = rtArg ? path.resolve(rtArg) : "";
if (!rt || !fs.existsSync(path.join(rt, "packages", "server", "package.json"))) {
  console.error("Usage: node build/build.mjs <harness-os-runtime-version-dir>");
  process.exit(1);
}

const server = path.join(rt, "packages", "server");
const dep = createRequire(path.join(server, "package.json"));
const ts = dep("typescript");
const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));

const stage = path.join(here, ".stage");
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, "src"), { recursive: true });
fs.cpSync(path.join(pkgRoot, "src"), path.join(stage, "src"), { recursive: true });
fs.writeFileSync(
  path.join(stage, "package.json"),
  JSON.stringify({ name: pkg.name, version: pkg.version, type: "module", private: true, main: "./dist/index.js" }, null, 2),
);

const serverTs = JSON.parse(fs.readFileSync(path.join(server, "tsconfig.json"), "utf8"));
const paths = { ...(serverTs.compilerOptions?.paths ?? {}) };
for (const key of Object.keys(paths)) {
  paths[key] = paths[key].map((value) => path.resolve(server, value));
}
const corePluginJs = path.join(server, "node_modules", "@prismshadow", "penguin-core", "dist", "plugin", "index.js");
const honoJs = dep.resolve("hono");
const toTypes = (file) => file.replace(/[\\/]cjs[\\/]/, "/types/").replace(/\.js$/, ".d.ts");
const typePaths = { ...paths };
typePaths["@prismshadow/penguin-core/plugin"] = [toTypes(corePluginJs)];
typePaths["hono"] = [path.join(server, "node_modules", "hono", "dist", "types", "index.d.ts")];

const baseOptions = {
  extends: path.join(rt, "tsconfig.base.json"),
  compilerOptions: {
    paths: typePaths,
    typeRoots: [path.dirname(path.dirname(dep.resolve("@types/node/package.json")))],
    noUncheckedIndexedAccess: false,
  },
  include: ["src/index.ts", path.join(server, "src", "*.d.ts")],
};
const tsconfigPath = path.join(stage, "tsconfig.json");
fs.writeFileSync(tsconfigPath, JSON.stringify(baseOptions, null, 2));

// Type-check our sources against the runtime's interfaces (errors inside the runtime are ignored).
const parsed = ts.getParsedCommandLineOfConfigFile(tsconfigPath, {}, ts.sys);
const program = ts.createProgram(parsed.fileNames, parsed.options);
const diagnostics = ts.getPreEmitDiagnostics(program).filter(
  (d) => !d.file || path.resolve(d.file.fileName).startsWith(stage + path.sep),
);
if (diagnostics.length > 0) {
  console.error(
    ts.formatDiagnostics(diagnostics, {
      getCurrentDirectory: () => stage,
      getCanonicalFileName: (f) => f,
      getNewLine: () => "\n",
    }),
  );
  process.exit(1);
}

// Project the plugin interfaces (cards + server module contributions) into ifaces.json.
execFileSync(
  process.execPath,
  [path.join(rt, "scripts", "penguin-kit.mjs"), "build", "--project", "tsconfig.json", "--sources", "src", "--out", "ifaces.json"],
  { cwd: stage, stdio: "inherit" },
);

// Bundle the server entry into one ESM file. Runtime sources are consumed through the server's
// tsconfig paths, so the host helpers and decorators are inlined; only Node built-ins stay external.
const bundleConfig = {
  ...baseOptions,
  compilerOptions: {
    ...baseOptions.compilerOptions,
    paths: {
      ...paths,
      "@prismshadow/penguin-core/plugin": [corePluginJs],
      hono: [honoJs],
    },
  },
};
fs.writeFileSync(path.join(stage, "bundle.json"), JSON.stringify(bundleConfig, null, 2));

const esbuild = createRequire(path.join(rt, "package.json"))("esbuild");
esbuild.buildSync({
  absWorkingDir: stage,
  entryPoints: ["src/index.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node24",
  outfile: "dist/index.js",
  tsconfig: "bundle.json",
  banner: { js: 'import{createRequire as mkRequire}from"node:module";const require=mkRequire(import.meta.url);' },
});

// Plain browser files: the page is copied as it is.
for (const d of ["ui"]) fs.cpSync(path.join(pkgRoot, d), path.join(stage, "dist", d), { recursive: true });

// Publish the stage output into the package root.
const distOut = path.join(pkgRoot, "dist");
fs.rmSync(distOut, { recursive: true, force: true });
fs.mkdirSync(distOut, { recursive: true });
fs.cpSync(path.join(stage, "dist"), distOut, { recursive: true });
fs.copyFileSync(path.join(stage, "ifaces.json"), path.join(pkgRoot, "ifaces.json"));

fs.rmSync(stage, { recursive: true, force: true });
console.log(`Built ${pkg.name}@${pkg.version}`);
