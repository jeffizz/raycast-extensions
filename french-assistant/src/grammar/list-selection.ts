import { PAGE } from "./store";

type PageRows = {
  parent: string | null;
  text: string;
  page: number;
  categories: readonly { id: string }[];
  hits: readonly { id: string }[];
};

// usePromise can retain the preceding page while the new query is in flight.
export function grammarPage<T extends PageRows>(
  result: T | undefined,
  parent: string | null,
  text: string,
  page: number,
) {
  if (result?.parent === parent && result.text === text && result.page === page)
    return result;
}

export function grammarSelection(
  rows: PageRows | undefined,
  selected?: string,
) {
  if (!rows) return;
  const categories = rows.categories.slice(0, PAGE);
  const hits = rows.hits.slice(0, PAGE);
  if (
    selected &&
    (categories.some((row) => "category:" + row.id === selected) ||
      hits.some((row) => "hit:" + row.id === selected))
  )
    return selected;
  if (categories.length) return "category:" + categories[0].id;
  if (hits.length) return "hit:" + hits[0].id;
  return undefined;
}

export function grammarNavigationTitle(
  scope: readonly { name: string }[],
  search: string,
) {
  const path = scope.map(({ name }) => name).join(" / ");
  if (path) return path;
  return search.trim() ? "Search Grammar Library" : "Grammar Library";
}
