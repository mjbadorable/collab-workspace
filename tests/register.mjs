// Lets `node --test` import the app's TypeScript directly (Node strips the types). It only teaches Node the two
// things the bundler does for us: the "@/..." alias and extensionless relative imports. No dependencies.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

registerHooks({
  resolve(specifier, context, nextResolve) {
    let base = null;
    if (specifier.startsWith("@/")) base = path.join(src, specifier.slice(2));
    else if (specifier.startsWith(".") && !path.extname(specifier) && context.parentURL?.startsWith("file:")) {
      base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
    }
    const file = base && [`${base}.ts`, `${base}.tsx`].find((candidate) => existsSync(candidate));
    return nextResolve(file ? pathToFileURL(file).href : specifier, context);
  },
});
