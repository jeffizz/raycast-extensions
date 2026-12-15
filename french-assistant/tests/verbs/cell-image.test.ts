import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";
import {
  cellImage,
  cardPalettes,
  paletteNames,
} from "../../src/verbs/cell-image";

test("practice cards separate prompts, cache by theme and draw a continuous blank", () => {
  for (const theme of ["light", "dark"] as const) {
    const input = {
      verb: "être",
      prompt: "je",
      main: "",
      style: "plain",
      theme,
    } as const;
    const path = cellImage(input);
    assert.equal(cellImage(input), path);
    assert.notEqual(
      cellImage({ ...input, theme: theme === "light" ? "dark" : "light" }),
      path,
    );
    const png = readFileSync(path);
    const width = png.readUInt32BE(16);
    const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    const pixel = (x: number, y: number) =>
      pixels.readUIntBE(y * (width * 3 + 1) + 1 + x * 3, 3);
    const bg = pixel(0, 0);
    const ink = (start: number, end: number) => {
      for (let y = 20; y < 85; y++)
        for (let x = start; x < end; x++) if (pixel(x, y) !== bg) return true;
      return false;
    };
    assert.ok(ink(0, 160));
    assert.ok(ink(320, width));
    assert.ok(!ink(160, 320));
    const line = pixel(240, 171);
    assert.notEqual(line, bg);
    for (let x = 170; x < 310; x++) assert.equal(pixel(x, 171), line);
  }
});

test("palettes render distinct cards in both themes without changing feedback", () => {
  for (const theme of ["light", "dark"] as const) {
    const input = {
      verb: "être",
      prompt: "je",
      main: "suis",
      style: "selected",
      theme,
    } as const;
    const images = new Set<string>();
    for (const scheme of paletteNames) {
      const palette = cardPalettes[scheme][theme];
      assert.deepEqual(palette.ok, cardPalettes.Classic[theme].ok);
      assert.deepEqual(palette.bad, cardPalettes.Classic[theme].bad);
      const path = cellImage({ ...input, scheme });
      const bytes = readFileSync(path);
      images.add(bytes.toString("base64"));
      assert.equal(path, cellImage({ ...input, scheme }));
    }
    assert.equal(images.size, paletteNames.length);
    assert.equal(cellImage(input), cellImage({ ...input, scheme: "Classic" }));
  }
});
