import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

test("the existing analysis shortcut launches an enabled interactive history view", async () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const commands = new Map<
    string,
    { mode: string; disabledByDefault?: boolean }
  >(
    manifest.commands.map((command: { name: string }) => [
      command.name,
      command,
    ]),
  );
  assert.equal(commands.get("analyze-french-text")?.mode, "no-view");

  const source = readFileSync("src/analyze-french-text.ts", "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const launcher = {} as { default: () => Promise<void> };
  const calls: unknown[] = [];
  const api = {
    LaunchType: { UserInitiated: "interactive" },
    launchCommand: async (options: unknown) => calls.push(options),
  };
  new Function("exports", "require", outputText)(launcher, () => api);
  await launcher.default();
  assert.deepEqual(calls, [{ name: "analysis-history", type: "interactive" }]);
  const view = commands.get("analysis-history");
  assert.equal(view?.mode, "view");
  assert.ok(!view?.disabledByDefault);
});
