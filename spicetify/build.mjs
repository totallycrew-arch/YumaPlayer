/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * esbuild driver for the Spicetify extension (TECHSTACK §2c).
 *   node build.mjs            bundle src/index.js -> dist/yuma-together.js
 *   node build.mjs --watch    rebuild on change (dev loop with `spicetify apply`)
 *   node build.mjs --deploy   bundle + copy into %APPDATA%\spicetify\Extensions
 */
import { build, context } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

const outfile = "dist/yuma-together.js";
const options = {
  entryPoints: ["src/index.js"],
  bundle: true,
  format: "iife",
  outfile,
  logLevel: "info",
};

const args = process.argv.slice(2);

if (args.includes("--watch")) {
  const ctx = await context(options);
  await ctx.watch();
} else {
  await build(options);
  if (args.includes("--deploy")) {
    const extDir = join(process.env.APPDATA, "spicetify", "Extensions");
    await mkdir(extDir, { recursive: true });
    await copyFile(outfile, join(extDir, "yuma-together.js"));
    console.log(`deployed -> ${join(extDir, "yuma-together.js")}`);
  }
}
