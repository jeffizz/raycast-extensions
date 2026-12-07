export type Example = { fr: string; zh?: string; note?: string };
export type Block = {
  kind: "rule" | "comparison" | "note" | "text" | "markdown";
  title?: string;
  text?: string;
  examples?: Example[];
  table?: { headers: string[]; rows: Example[][] };
  legacyExamples?: string;
  children?: Block[];
};
export type GrammarDocument = { version: 1; blocks: Block[] };

export class GrammarDocumentError extends Error {
  constructor(
    readonly path: string,
    readonly reason: string,
  ) {
    super(`Invalid grammar document at ${path}: ${reason}`);
  }
}

export const MAX_DOCUMENT = 20000;
export function parseDocument(value: unknown): GrammarDocument {
  const invalid = (path: string, message: string): never => {
    throw new GrammarDocumentError(path, message);
  };
  const obj = (v: unknown, path: string) => {
    if (!v || typeof v !== "object" || Array.isArray(v))
      return invalid(path, "expected an object.");
    return v as Record<string, unknown>;
  };
  const str = (v: unknown, max: number, path: string, allowEmpty = false) => {
    if (
      typeof v !== "string" ||
      v.length > max ||
      v.includes("\0") ||
      (!allowEmpty && !v.trim())
    )
      return invalid(
        path,
        `expected ${allowEmpty ? "" : "non-empty "}text up to ${max} characters.`,
      );
    return v;
  };
  const list = (v: unknown, max: number, path: string) =>
    Array.isArray(v) && v.length <= max
      ? (v as unknown[])
      : invalid(path, `expected an array with up to ${max} items.`);
  const example = (v: unknown, path: string, tableCell = false) => {
    const e = obj(v, path);
    str(e.fr, 3500, path + ".fr", tableCell);
    if (e.zh !== undefined) str(e.zh, 2000, path + ".zh", true);
    if (e.note !== undefined) str(e.note, 1000, path + ".note", true);
  };
  const root = obj(value, "document");
  if (root.version !== 1) invalid("document.version", "expected version 1.");
  if (JSON.stringify(root).length > MAX_DOCUMENT)
    invalid("document", `exceeds ${MAX_DOCUMENT} characters.`);
  const blocks = list(root.blocks, 32, "blocks");
  if (!blocks.length) invalid("blocks", "expected at least one block.");
  let count = 0;
  function check(item: unknown, depth: number, path: string) {
    if (++count > 32) invalid(path, "more than 32 total blocks.");
    if (depth > 4) invalid(path, "more than five heading levels.");
    const b = obj(item, path);
    if (
      typeof b.kind !== "string" ||
      !["rule", "comparison", "note", "text", "markdown"].includes(b.kind)
    )
      invalid(
        path + ".kind",
        "expected rule, comparison, note, text, or markdown.",
      );
    const title =
      b.title === undefined ? "" : str(b.title, 180, path + ".title", true);
    const text =
      b.text === undefined ? "" : str(b.text, 10000, path + ".text", true);
    const legacy =
      b.legacyExamples === undefined
        ? ""
        : str(b.legacyExamples, 4000, path + ".legacyExamples", true);
    const examples =
      b.examples === undefined ? [] : list(b.examples, 40, path + ".examples");
    examples.forEach((e, i) => example(e, `${path}.examples[${i}]`));
    if (b.table !== undefined) {
      const tablePath = path + ".table";
      const table = obj(b.table, tablePath);
      const headers = list(table.headers, 10, tablePath + ".headers");
      const rows = list(table.rows, 40, tablePath + ".rows");
      if (!headers.length || !rows.length)
        invalid(tablePath, "expected headers and at least one row.");
      headers.forEach((h, i) => str(h, 180, `${tablePath}.headers[${i}]`));
      rows.forEach((row, i) => {
        const rowPath = `${tablePath}.rows[${i}]`;
        const cells = list(row, 10, rowPath);
        if (cells.length !== headers.length)
          invalid(
            rowPath,
            `expected ${headers.length} cells, received ${cells.length}.`,
          );
        cells.forEach((cell, j) => example(cell, `${rowPath}[${j}]`, true));
      });
    }
    const children =
      b.children === undefined ? [] : list(b.children, 32, path + ".children");
    if (
      !text.trim() &&
      !b.table &&
      !legacy.trim() &&
      !examples.length &&
      !children.length
    )
      invalid(path, "a block needs content or children.");
    if (children.length && !title.trim())
      invalid(path + ".title", "a parent block needs a title.");
    children.forEach((child, i) =>
      check(child, depth + 1, `${path}.children[${i}]`),
    );
  }
  blocks.forEach((block, i) => check(block, 0, `blocks[${i}]`));
  return value as GrammarDocument;
}

export function legacyDocument(
  body: string,
  examples: string,
): GrammarDocument {
  return {
    version: 1,
    blocks: [{ kind: "markdown", text: body, legacyExamples: examples }],
  };
}

function cell(text: string) {
  return text.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
}

export function outline(
  blocks: Block[],
  path: number[] = [],
  prefix = "",
): { block: Block; path: number[]; number: string; depth: number }[] {
  let ordinal = 0;
  return blocks.flatMap((block, index) => {
    const next = [...path, index];
    const number = block.title?.trim() ? prefix + ++ordinal : "";
    return [
      { block, path: next, number, depth: path.length },
      ...outline(block.children ?? [], next, number ? number + "." : prefix),
    ];
  });
}

function headingText(title: string) {
  return title
    .replace(/\s+/g, " ")
    .trim()
    .replace(
      /^(?:[（(]\d+[）)]|\d+(?:[.．]\d+)+(?:[.．、)](?!\d)|(?=\s))|\d+[.．、)](?!\d)|[一二三四五六七八九十]+、)\s*(?=\S)/u,
      "",
    );
}

type ExampleDisplay = {
  notes: boolean;
  translations: boolean;
  escape: (text: string) => string;
};

export function projectDocument(
  doc: GrammarDocument,
  display?: ExampleDisplay,
) {
  const blocks = outline(doc.blocks).map(({ block: b, number, depth }) => {
    const title = b.title ? headingText(b.title) : "";
    const example = (e: Example) =>
      cell(e.fr) +
      (e.note ? "（" + cell(e.note) + "）" : "") +
      (e.zh
        ? " {{zh:" +
          cell(e.zh).replace(/[{}]/g, "").replace(/\\\|/g, "｜") +
          "}}"
        : "");
    const escapedCell = (value: string) => display!.escape(cell(value));
    const translation = (e: Example) =>
      display?.translations && e.zh?.trim() ? escapedCell(e.zh) : "";
    const note = (e: Example, sharesCell: boolean) => {
      if (!display?.notes || !e.note?.trim()) return "";
      const annotation = escapedCell(e.note);
      return sharesCell ? "（" + annotation + "）" : annotation;
    };
    const tableCell = (e: Example) => {
      if (!display) return example(e);
      const fr = escapedCell(e.fr);
      const zh = translation(e);
      return [fr, zh, note(e, Boolean(fr.trim() || zh))]
        .filter(Boolean)
        .join("<br>");
    };
    const hasTranslations =
      display?.translations && b.examples?.some((e) => e.zh?.trim());
    const hasNotes = display?.notes && b.examples?.some((e) => e.note?.trim());
    const annotationHeader = hasTranslations
      ? hasNotes
        ? "Translation and Note"
        : "Translation"
      : hasNotes
        ? "Note"
        : "";
    const hasExampleTable = Boolean(display && b.examples?.length);
    const exampleTable =
      display && b.examples?.length
        ? [
            annotationHeader
              ? "| Example | " + annotationHeader + " |"
              : "| Example |",
            annotationHeader ? "| --- | --- |" : "| --- |",
            ...b.examples.map(
              (e) =>
                "| " +
                escapedCell(e.fr) +
                " |" +
                (annotationHeader
                  ? " " +
                    [translation(e), note(e, Boolean(translation(e)))]
                      .filter(Boolean)
                      .join("<br>") +
                    " |"
                  : ""),
            ),
          ].join("\n")
        : b.examples?.map((e) => "- " + example(e)).join("\n");
    const table = b.table;
    return {
      title: title ? number + ". " + (display?.escape(title) ?? title) : "",
      depth,
      hasExampleTable,
      body: [
        b.text && (display?.escape(b.text) ?? b.text),
        table &&
          [
            "| " +
              table.headers.map(display ? escapedCell : cell).join(" | ") +
              " |",
            "| " + table.headers.map(() => "---").join(" | ") + " |",
            ...table.rows.map(
              (row) => "| " + row.map(tableCell).join(" | ") + " |",
            ),
          ].join("\n"),
      ]
        .filter(Boolean)
        .join("\n\n"),
      examples: [
        exampleTable,
        b.legacyExamples &&
          (display?.escape(b.legacyExamples) ?? b.legacyExamples),
      ]
        .filter(Boolean)
        .join("\n\n"),
    };
  });
  return {
    body: blocks
      .map((b) =>
        [
          b.title && "#".repeat(Math.min(6, 2 + b.depth)) + " " + b.title,
          b.body,
        ]
          .filter(Boolean)
          .join("\n\n"),
      )
      .join("\n\n"),
    examples: blocks
      .filter((b) => b.examples)
      .map((b) =>
        [
          b.title && "#".repeat(Math.min(6, 2 + b.depth)) + " " + b.title,
          b.examples,
        ]
          .filter(Boolean)
          .join("\n\n"),
      )
      .join("\n\n"),
    blocks,
  };
}

export function renderDocument(
  doc: GrammarDocument,
  inline: boolean,
  display?: ExampleDisplay,
) {
  const { body, examples, blocks } = projectDocument(doc, display);
  if (!inline)
    return [body, examples && "## Examples\n\n" + examples]
      .filter(Boolean)
      .join("\n\n");
  return blocks
    .map((b) =>
      [
        b.title && "#".repeat(Math.min(6, 2 + b.depth)) + " " + b.title,
        b.body,
        b.examples &&
          (b.hasExampleTable ? b.examples : "**Examples**\n\n" + b.examples),
      ]
        .filter(Boolean)
        .join("\n\n"),
    )
    .join("\n\n");
}
