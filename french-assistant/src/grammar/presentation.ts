export function exampleMarkdown(value: string) {
  const text = value.trim();
  if (!text) return "";
  const formatted =
    /^(?: {0,3}(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\|))|^\s*:?-{3,}:?\s*\|/m.test(
      text,
    );
  return formatted
    ? text
    : text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => "- " + line)
        .join("\n");
}

type HeadingBlock = { key: string; text: string; content: string };

function headingBlocks(markdown: string): HeadingBlock[] {
  const headings = [...markdown.matchAll(/^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*$/gm)];
  return [
    {
      key: "",
      text: markdown.slice(0, headings[0]?.index ?? markdown.length).trim(),
      content: "",
    },
    ...headings.map((heading, index) => {
      const end = headings[index + 1]?.index ?? markdown.length;
      return {
        key: heading[1]
          .replace(/[ \t]+#+$/, "")
          .trim()
          .normalize("NFC"),
        text: markdown.slice(heading.index, end).trim(),
        content: markdown.slice(heading.index + heading[0].length, end).trim(),
      };
    }),
  ];
}

export function sectionContent(
  body: string,
  examples: string,
  inline: boolean,
) {
  const groups = headingBlocks(examples);
  if (inline && !/^(?: {0,3})(?:`{3,}|~{3,})/m.test(examples)) {
    examples = groups
      .filter((group) => !group.key || group.content)
      .map(({ text }) => text)
      .filter(Boolean)
      .join("\n\n");
  }
  const separate = () =>
    [body, examples.trim() && "## Examples\n\n" + exampleMarkdown(examples)]
      .filter(Boolean)
      .join("\n\n");
  if (!inline || /^(?: {0,3})(?:`{3,}|~{3,})/m.test(body + "\n" + examples))
    return separate();
  const rules = headingBlocks(body);
  const nonemptyGroups = groups.filter((group) => !group.key || group.content);
  const used = new Set<HeadingBlock>();
  const rendered = rules.map((rule) => {
    if (!rule.key || rules.filter(({ key }) => key === rule.key).length !== 1)
      return rule.text;
    const matches = nonemptyGroups.filter(({ key }) => key === rule.key);
    if (matches.length !== 1 || !matches[0].content) return rule.text;
    used.add(matches[0]);
    return (
      rule.text + "\n\n**Examples**\n\n" + exampleMarkdown(matches[0].content)
    );
  });
  if (!used.size) return separate();
  const remaining = nonemptyGroups
    .filter((group) => !used.has(group))
    .map(({ text }) => text)
    .filter(Boolean)
    .join("\n\n");
  if (remaining) rendered.push("## Examples\n\n" + exampleMarkdown(remaining));
  return rendered.filter(Boolean).join("\n\n");
}

// Call only after escaping user-authored HTML. The table break is app-generated.
export function displayExampleTranslations(escaped: string, visible: boolean) {
  return escaped
    .split("\n")
    .map((line) => {
      const tableRow = /(^|[^\\])\|/.test(line);
      return line.replace(
        /[ \t]*\{\{zh:([^{}\r\n]+)\}\}/g,
        (_, translation: string) =>
          visible
            ? (tableRow ? "<br>" : " — ") +
              translation.trim().replace(/([*_~`|])/g, "\\$1")
            : "",
      );
    })
    .join("\n");
}
