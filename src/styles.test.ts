import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// Custom properties may also be set from code (style bindings, setProperty).
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(join(dir, entry.name)) : /\.(ts|vue)$/.test(entry.name) ? [join(dir, entry.name)] : [],
  );
const code = sources(new URL(".", import.meta.url).pathname)
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");

const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));

describe("styles.css custom properties", () => {
  it("never defines a property in terms of itself", () => {
    const loops = [...css.matchAll(/(--[\w-]+)\s*:[^;]*var\(\1[,)]/g)].map((match) => match[1]);
    expect(loops).toEqual([]);
  });

  it("defines every property it reads without a fallback", () => {
    const read = new Set([...css.matchAll(/var\((--[\w-]+)\)/g)].map((match) => match[1]!));
    const missing = [...read].filter((name) => !defined.has(name) && !code.includes(`'${name}'`) && !code.includes(`"${name}"`) && !code.includes(`${name}:`));
    expect(missing).toEqual([]);
  });
});
