import { gridRows } from "../../src/verbs/practice-mine-model";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";
import {
  cellImage,
  cardPalettes,
  paletteNames,
  corners,
  labelOptions,
  cellPositions,
  repeatLabels,
  defaultPositions,
  moveLabel,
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

test("moving a label to an occupied corner swaps both positions", () => {
  const left = moveLabel(defaultPositions, "prompt", "Bottom Left");
  assert.deepEqual(left, { verb: "Top Left", prompt: "Bottom Left" });
  assert.deepEqual(moveLabel(left, "verb", "Bottom Left"), {
    verb: "Bottom Left",
    prompt: "Top Left",
  });
  assert.deepEqual(moveLabel(left, "prompt", "Top Left"), {
    verb: "Bottom Left",
    prompt: "Top Left",
  });
});
test("all 21 layouts show only the requested labels and cache separately", () => {
  const files = new Set<string>();
  for (const verb of labelOptions)
    for (const prompt of labelOptions) {
      if (verb !== "Hidden" && verb === prompt) continue;
      const path = cellImage({
        verb: "être",
        prompt: "je",
        positions: { verb, prompt },
        theme: "light",
        main: "",
        style: "plain",
      });
      files.add(path);
      const png = readFileSync(path);
      const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
      for (const corner of corners) {
        const left = corner.endsWith("Left") ? 0 : 320;
        const top = corner.startsWith("Top") ? 0 : 190;
        let ink = 0;
        for (let y = top; y < top + 80; y++)
          for (let x = left; x < left + 160; x++)
            if (pixels[y * 1441 + 1 + x * 3] !== pixels[1]) ink++;
        assert.equal(ink > 0, corner === verb || corner === prompt);
      }
    }
  assert.equal(files.size, 21);
});

test("hiding both labels survives a preference round trip and allows restoring either", () => {
  const hidden = moveLabel(
    moveLabel(defaultPositions, "verb", "Hidden"),
    "prompt",
    "Hidden",
  );
  assert.deepEqual(hidden, { verb: "Hidden", prompt: "Hidden" });
  assert.deepEqual(
    moveLabel(JSON.parse(JSON.stringify(hidden)), "prompt", "Bottom Left"),
    { verb: "Hidden", prompt: "Bottom Left" },
  );
});

test("first-only labels track the grid axes on each page independently", () => {
  const positions = { verb: "Top Right", prompt: "Bottom Left" } as const;
  for (const layout of ["persons", "tenses"] as const)
    for (const mode of [5, "parts"] as const)
      for (const verbs of [["être", "avoir"], ["venir", "partir"], ["aller"]]) {
        const rows = gridRows(verbs, mode, layout);
        rows.forEach((row, y) =>
          row.forEach((slot, x) => {
            const verb =
              (layout === "tenses" ? y : x) === 0 ? positions.verb : "Hidden";
            const prompt =
              (layout === "tenses" ? x : y) === 0 ? positions.prompt : "Hidden";
            assert.deepEqual(
              cellPositions(
                positions,
                { verb: true, prompt: true },
                slot,
                verbs[0],
              ),
              { verb, prompt },
            );
            assert.deepEqual(
              cellPositions(
                positions,
                { verb: true, prompt: false },
                slot,
                verbs[0],
              ),
              { verb, prompt: positions.prompt },
            );
            assert.deepEqual(
              cellPositions(
                { ...positions, verb: "Hidden" },
                { verb: false, prompt: true },
                slot,
                verbs[0],
              ),
              { verb: "Hidden", prompt },
            );
            assert.deepEqual(
              cellPositions(positions, repeatLabels, slot, verbs[0]),
              positions,
            );
          }),
        );
      }
});
