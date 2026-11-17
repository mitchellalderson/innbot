/**
 * The reply to post from a run's turn texts. Usually the last turn's text. But when an earlier turn
 * holds the substantive answer (written next to a tool call like memory_save) and the last turn is a
 * short afterword ("I saved the details"), the answer comes first and the afterword follows it.
 */
export const answerFrom = (turnTexts: string[], last: string): string => {
  const final = last.trim();
  const longest = turnTexts.reduce((a, b) => (b.length > a.length ? b : a), "");
  if (!longest || longest === final || final.includes(longest)) return final || longest;
  // Only when the earlier text is clearly the answer: substantial, and much longer than the ending.
  if (longest.length < 300 || longest.length < final.length * 2) return final || longest;
  return final ? `${longest}\n\n${final}` : longest;
};
