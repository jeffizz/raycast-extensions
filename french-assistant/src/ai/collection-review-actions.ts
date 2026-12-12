import {
  ALL_ANALYSES,
  TEMPORARY_ANALYSES,
  type CollectionContent,
} from "./reading-history";

export const overviewTitles: Record<CollectionContent, string> = {
  texts: "Analyses",
  collocations: "Collocations",
  vocabulary: "Vocabulary (Recommended)",
};

// Raycast reserves Command-Return for the second action. Empty collections
// have no analysis to open, so Images takes the primary slot instead.
export function reviewActions(
  id: string,
  hasPrimary: boolean,
): (CollectionContent | "images")[] {
  if (id === ALL_ANALYSES || id === TEMPORARY_ANALYSES) return [];
  return hasPrimary
    ? ["texts", "collocations", "vocabulary", "images"]
    : ["images", "texts", "collocations", "vocabulary"];
}
