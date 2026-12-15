import { createHash } from "crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { crc32, deflateSync } from "zlib";
import font from "./font.json";

type Glyph = { w: number; h: number; a: string };

const glyphs = font.glyphs as Record<string, Glyph>;
const cache = new Map<string, { w: number; h: number; px: Uint8Array }>();

function glyph(ch: string) {
  if (ch === " ") return { w: 16, h: 4, px: new Uint8Array(64) };
  const found = cache.get(ch);
  if (found) return found;
  const raw = glyphs[ch];
  if (!raw) return null;
  const decoded = {
    w: raw.w,
    h: raw.h,
    px: new Uint8Array(Buffer.from(raw.a, "base64")),
  };
  cache.set(ch, decoded);
  return decoded;
}

type Rgb = [number, number, number];
export type CellStyle = "plain" | "selected" | "bad" | "ok" | "revealed" | "na";
type Theme = "light" | "dark";
type Palette = Record<CellStyle, { bg: Rgb; ink: Rgb }> & {
  label: Rgb;
  line: Rgb;
};

const classic: Record<Theme, Palette> = {
  light: {
    plain: { bg: [250, 251, 252], ink: [30, 39, 54] },
    selected: { bg: [226, 239, 255], ink: [24, 87, 180] },
    ok: { bg: [231, 247, 239], ink: [13, 112, 74] },
    bad: { bg: [255, 239, 237], ink: [183, 48, 56] },
    revealed: { bg: [235, 241, 249], ink: [39, 67, 101] },
    na: { bg: [242, 243, 245], ink: [165, 172, 182] },
    label: [81, 93, 111],
    line: [188, 198, 211],
  },
  dark: {
    plain: { bg: [47, 50, 56], ink: [242, 245, 250] },
    selected: { bg: [36, 62, 96], ink: [153, 203, 255] },
    ok: { bg: [30, 63, 52], ink: [128, 230, 181] },
    bad: { bg: [74, 43, 48], ink: [255, 154, 154] },
    revealed: { bg: [43, 55, 72], ink: [211, 226, 248] },
    na: { bg: [37, 39, 44], ink: [133, 141, 154] },
    label: [192, 201, 214],
    line: [105, 116, 132],
  },
};

function tone(bg: number, ink: number) {
  return { bg: rgb(bg), ink: rgb(ink) };
}

function rgb(hex: number): Rgb {
  return [hex >> 16, (hex >> 8) & 255, hex & 255];
}

// Share grading colors so red and green always mean the same thing.
export const cardPalettes = {
  Classic: classic,
  Coast: {
    light: {
      ...classic.light,
      plain: tone(0xeffaf9, 0x123b42),
      selected: tone(0xb8e9eb, 0x005468),
      revealed: tone(0xd9eff5, 0x155064),
      label: rgb(0x345f66),
      line: rgb(0x89b7bc),
    },
    dark: {
      ...classic.dark,
      plain: tone(0x203538, 0xe2fbfc),
      selected: tone(0x115767, 0x98f4ff),
      revealed: tone(0x25424c, 0xb3e2f0),
      label: rgb(0xb1d4d7),
      line: rgb(0x65929a),
    },
  },
  Lavender: {
    light: {
      ...classic.light,
      plain: tone(0xf7f4ff, 0x392957),
      selected: tone(0xe0d4ff, 0x56239a),
      revealed: tone(0xeae6fc, 0x45397e),
      label: rgb(0x61547a),
      line: rgb(0xb4a7d2),
    },
    dark: {
      ...classic.dark,
      plain: tone(0x322d42, 0xf5efff),
      selected: tone(0x513c78, 0xebdcff),
      revealed: tone(0x3e3859, 0xd4ccff),
      label: rgb(0xd1c5e9),
      line: rgb(0x9184af),
    },
  },
  Amber: {
    light: {
      ...classic.light,
      plain: tone(0xfff8e9, 0x453221),
      selected: tone(0xffdf9b, 0x753c05),
      revealed: tone(0xf5e8cd, 0x65451b),
      label: rgb(0x715837),
      line: rgb(0xcbb28c),
    },
    dark: {
      ...classic.dark,
      plain: tone(0x383127, 0xfff1d5),
      selected: tone(0x64441b, 0xffdf96),
      revealed: tone(0x483e2c, 0xf1dcb8),
      label: rgb(0xe2cda9),
      line: rgb(0x9d8560),
    },
  },
  Rose: {
    light: {
      ...classic.light,
      plain: tone(0xfff4fa, 0x47263e),
      selected: tone(0xf8d3ea, 0x842064),
      revealed: tone(0xf3e2f1, 0x683961),
      label: rgb(0x754963),
      line: rgb(0xd1a1be),
    },
    dark: {
      ...classic.dark,
      plain: tone(0x3c2a37, 0xffedf7),
      selected: tone(0x683354, 0xffcfed),
      revealed: tone(0x50354c, 0xf1cce9),
      label: rgb(0xe3bfd5),
      line: rgb(0xa57794),
    },
  },
} satisfies Record<string, Record<Theme, Palette>>;

export type CardPalette = keyof typeof cardPalettes;
export const paletteNames = Object.keys(cardPalettes) as CardPalette[];

const clipW = 480;
const clipH = 270;

const MAX_PREVIEW_FILES = 256;
let previewDirectory: string | undefined;
const previewFiles = new Set<string>();

function previewFile(key: string) {
  if (!previewDirectory) {
    const directory = mkdtempSync(
      join(tmpdir(), "french-assistant-verb-previews-"),
    );
    previewDirectory = directory;
    process.once("exit", () => {
      try {
        rmSync(directory, { recursive: true, force: true });
      } catch {
        /* Temporary files can be reclaimed by macOS. */
      }
    });
  }
  const file = join(
    previewDirectory,
    createHash("sha1").update(key).digest("hex") + ".png",
  );
  previewFiles.delete(file);
  previewFiles.add(file);
  if (previewFiles.size > MAX_PREVIEW_FILES) {
    const oldest = previewFiles.values().next().value!;
    rmSync(oldest, { force: true });
    previewFiles.delete(oldest);
  }
  return file;
}

export const corners = [
  "Top Left",
  "Top Right",
  "Bottom Left",
  "Bottom Right",
] as const;
export const labelOptions = [...corners, "Hidden"] as const;
type Corner = (typeof labelOptions)[number];
export type LabelPositions = { verb: Corner; prompt: Corner };
export const defaultPositions: LabelPositions = {
  verb: "Top Left",
  prompt: "Top Right",
};

export type FirstOnly = Record<keyof LabelPositions, boolean>;
export const repeatLabels: FirstOnly = { verb: false, prompt: false };

// The person index and verb order follow the labels when the grid is transposed.
export function cellPositions(
  positions: LabelPositions,
  firstOnly: FirstOnly,
  slot: { verb: string; row: number },
  firstVerb: string,
): LabelPositions {
  return {
    verb: firstOnly.verb && slot.row !== 0 ? "Hidden" : positions.verb,
    prompt:
      firstOnly.prompt && slot.verb !== firstVerb ? "Hidden" : positions.prompt,
  };
}

export function moveLabel(
  positions: LabelPositions,
  label: keyof LabelPositions,
  corner: Corner,
): LabelPositions {
  const other = label === "verb" ? "prompt" : "verb";
  return corner !== "Hidden" && positions[other] === corner
    ? { verb: positions.prompt, prompt: positions.verb }
    : { ...positions, [label]: corner };
}

export function cellImage({
  verb,
  prompt,
  main,
  style,
  correct,
  theme,
  scheme = "Classic",
  positions = defaultPositions,
}: {
  verb: string;
  prompt: string;
  main: string;
  style: CellStyle;
  correct?: string;
  theme: Theme;
  scheme?: CardPalette;
  positions?: LabelPositions;
}) {
  const file = previewFile(
    JSON.stringify([
      positions.verb,
      positions.prompt,
      scheme,
      theme,
      style,
      verb,
      prompt,
      main,
      correct,
    ]),
  );
  if (existsSync(file)) return file;

  const palette = cardPalettes[scheme][theme];
  const { bg, ink } = palette[style];
  const pixels = new Uint8Array(clipW * clipH * 3);
  fillRect(pixels, clipW, 0, 0, clipW, clipH, bg);

  // Reserve space for the person and shrink long infinitives independently.
  const label = style === "selected" || style === "na" ? ink : palette.label;
  const promptWidth = Math.min(
    190,
    Math.ceil((textWidth(prompt) * 50) / textHeight(prompt)) + 8,
  );
  const verbTop = positions.verb.startsWith("Top");
  const promptTop = positions.prompt.startsWith("Top");
  const hasTop = verbTop || promptTop;
  const hasBottom =
    positions.verb.startsWith("Bottom") ||
    positions.prompt.startsWith("Bottom");
  const split = hasTop && hasBottom;
  const verbWidth =
    split || positions.prompt === "Hidden" ? 416 : 416 - promptWidth - 16;
  function drawLabel(
    text: string,
    corner: Corner,
    width: number,
    top: boolean,
  ) {
    if (corner === "Hidden") return;
    const left = corner.endsWith("Left");
    const inset = split ? 16 : 30;
    drawFitted(
      pixels,
      text,
      left ? 32 : clipW - 32 - width,
      width,
      top ? inset : clipH - inset - 50,
      50,
      label,
      left ? "left" : "right",
    );
  }
  drawLabel(verb, positions.verb, verbWidth, verbTop);
  drawLabel(prompt, positions.prompt, promptWidth, promptTop);

  // Keep both feedback lines between the labels, even on opposite edges.
  const center = hasTop === hasBottom ? 135 : hasTop ? 158 : 112;
  if (correct) {
    const height = split ? 64 : 76;
    drawFitted(pixels, main, 22, 436, center - height, height - 5, ink);
    drawFitted(pixels, correct, 22, 436, center + 2, height, palette.ok.ink);
  } else if (main) {
    drawFitted(pixels, main, 22, 436, center - 44, 88, ink);
  } else {
    const width = style === "na" ? 48 : 160;
    const line = style === "plain" ? palette.line : ink;
    fillRound(pixels, (clipW - width) / 2, center + 11, width, 5, 2, line);
  }
  writeFileSync(file, png(clipW, clipH, pixels));
  return file;
}

function drawFitted(
  pixels: Uint8Array,
  text: string,
  boxX: number,
  boxW: number,
  top: number,
  destH: number,
  color: Rgb,
  align: "left" | "center" | "right" = "center",
) {
  const srcH = textHeight(text);
  if (!text || !srcH) return;
  let scale = destH / srcH;
  let width = textWidth(text) * scale;
  const maxW = boxW - 8;
  if (width > maxW && width > 0) {
    scale *= maxW / width;
    width = maxW;
  }
  const offset = align === "left" ? 0 : align === "right" ? 1 : 0.5;
  let x = boxX + 4 + Math.round((maxW - width) * offset);
  for (const ch of text) {
    const drawn = glyph(ch);
    if (!drawn) {
      x += Math.round(12 * scale);
      continue;
    }
    const dw = Math.max(1, Math.round((drawn.w + 1) * scale));
    const dh = Math.max(1, Math.round(drawn.h * scale));
    blitGlyph(
      pixels,
      drawn,
      x,
      top + Math.max(0, Math.round((destH - dh) / 2)),
      dw,
      dh,
      color,
    );
    x += dw;
  }
}

function blitGlyph(
  pixels: Uint8Array,
  drawn: { w: number; h: number; px: Uint8Array },
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  color: Rgb,
) {
  for (let y = 0; y < dh; y++) {
    const py = dy + y;
    if (py < 0 || py >= clipH) continue;
    const sy0 = (y * drawn.h) / dh;
    const sy1 = ((y + 1) * drawn.h) / dh;
    for (let x = 0; x < dw; x++) {
      const px = dx + x;
      if (px < 0 || px >= clipW) continue;
      const alpha = coverage(
        drawn,
        (x * drawn.w) / dw,
        sy0,
        ((x + 1) * drawn.w) / dw,
        sy1,
      );
      if (alpha < 0.02) continue;
      const i = (py * clipW + px) * 3;
      pixels[i] = Math.round(pixels[i] * (1 - alpha) + color[0] * alpha);
      pixels[i + 1] = Math.round(
        pixels[i + 1] * (1 - alpha) + color[1] * alpha,
      );
      pixels[i + 2] = Math.round(
        pixels[i + 2] * (1 - alpha) + color[2] * alpha,
      );
    }
  }
}

function coverage(
  drawn: { w: number; h: number; px: Uint8Array },
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  const ix0 = Math.max(0, Math.floor(x0));
  const iy0 = Math.max(0, Math.floor(y0));
  const ix1 = Math.min(drawn.w, Math.ceil(x1));
  const iy1 = Math.min(drawn.h, Math.ceil(y1));
  let sum = 0;
  let area = 0;
  for (let y = iy0; y < iy1; y++) {
    const hy = Math.min(y + 1, y1) - Math.max(y, y0);
    if (hy <= 0) continue;
    for (let x = ix0; x < ix1; x++) {
      const hx = Math.min(x + 1, x1) - Math.max(x, x0);
      if (hx <= 0) continue;
      sum += drawn.px[y * drawn.w + x] * hx * hy;
      area += hx * hy;
    }
  }
  return area ? sum / (area * 255) : 0;
}

function textHeight(text: string) {
  let height = 0;
  for (const ch of text) height = Math.max(height, glyph(ch)?.h ?? 0);
  return height || 40;
}

function textWidth(text: string) {
  let width = 0;
  for (const ch of text) width += (glyph(ch)?.w ?? 14) + 1;
  return width;
}

function fillRect(
  pixels: Uint8Array,
  stride: number,
  x: number,
  y: number,
  w: number,
  h: number,
  color: Rgb,
) {
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(stride, x + w);
  const y1 = Math.min(clipH, y + h);
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const i = (py * stride + px) * 3;
      pixels[i] = color[0];
      pixels[i + 1] = color[1];
      pixels[i + 2] = color[2];
    }
  }
}

function fillRound(
  pixels: Uint8Array,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  color: Rgb,
) {
  const r = Math.min(radius, Math.floor(w / 2), Math.floor(h / 2));
  for (let py = 0; py < h; py++) {
    const yy = y + py;
    if (yy < 0 || yy >= clipH) continue;
    for (let px = 0; px < w; px++) {
      if (!inRound(px, py, w, h, r)) continue;
      const xx = x + px;
      if (xx < 0 || xx >= clipW) continue;
      const i = (yy * clipW + xx) * 3;
      pixels[i] = color[0];
      pixels[i + 1] = color[1];
      pixels[i + 2] = color[2];
    }
  }
}

function inRound(px: number, py: number, w: number, h: number, r: number) {
  let cx = -1;
  let cy = -1;
  if (px < r && py < r) {
    cx = r;
    cy = r;
  } else if (px >= w - r && py < r) {
    cx = w - r - 1;
    cy = r;
  } else if (px < r && py >= h - r) {
    cx = r;
    cy = h - r - 1;
  } else if (px >= w - r && py >= h - r) {
    cx = w - r - 1;
    cy = h - r - 1;
  }
  if (cx < 0) return true;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

function png(width: number, height: number, rgb: Uint8Array) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    rgb.subarray(y * width * 3, (y + 1) * width * 3).forEach((value, index) => {
      raw[row + 1 + index] = value;
    });
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr(width, height)),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function ihdr(width: number, height: number) {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8;
  data[9] = 2;
  return data;
}

function chunk(type: string, data: Buffer) {
  const name = Buffer.from(type);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])) >>> 0);
  return Buffer.concat([size, name, data, crc]);
}
