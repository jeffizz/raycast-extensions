import {
  ALL_ANALYSES,
  ANALYSIS_INBOX,
  TEMPORARY_ANALYSES,
  type CollectionContent,
} from "./reading-history";

export const overviewTitles: Record<CollectionContent, string> = {
  texts: "Analyses",
  collocations: "Collocations",
  vocabulary: "Vocabulary (Recommended)",
};

type ReviewAction = CollectionContent | "images" | "document" | "addText";

// Raycast reserves Command-Return for the second action. Empty collections
// have no analysis to open, so Images takes the primary slot instead.
export function reviewActions(
  id: string,
  hasPrimary: boolean,
  hasText: boolean,
): ReviewAction[] {
  if (id === ALL_ANALYSES || id === TEMPORARY_ANALYSES) return [];
  const actions: ReviewAction[] = ["texts", "collocations", "vocabulary"];
  if (id !== ANALYSIS_INBOX) {
    if (hasText) actions.unshift("document");
    else actions.splice(1, 0, "addText");
  }
  if (hasPrimary) actions.push("images");
  else actions.unshift("images");
  return actions;
}
