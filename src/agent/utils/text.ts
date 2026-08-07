export function normalize(input: string) {
  return input.trim().toLowerCase();
}

export function includesAny(input: string, keywords: string[]) {
  const text = normalize(input);
  return keywords.some((keyword) => text.includes(keyword.toLowerCase()));
}

export function extractNumbers(input: string) {
  return [...input.matchAll(/(\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]));
}

export function extractTimeRange(input: string) {
  const match = input.match(/近\s*(\d+)\s*天|最近\s*(\d+)\s*天|(\d+)\s*天内/);
  const days = Number(match?.[1] ?? match?.[2] ?? match?.[3] ?? 30);
  return `${days}d`;
}

export function splitByLogicWords(input: string) {
  return input
    .replace(/[，,。；;]/g, " 且 ")
    .replace(/并且|同时|以及|和/g, " 且 ")
    .replace(/或者|或/g, " 或 ")
    .replace(/但是|但|排除|不要|未|没有|不/g, " 非 ")
    .split(/\s+(且|或|非)\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function makeId(prefix: string, index: number) {
  return `${prefix}_${String(index + 1).padStart(2, "0")}`;
}
