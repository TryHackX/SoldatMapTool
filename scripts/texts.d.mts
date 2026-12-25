type Words = string | Record<string, string>;
export function checkLanguage(id?: string): Promise<{ missing: string[]; damaged: string[]; unused: string[]; other: string[] }>;
export function otherWords(language: { fixed?: Record<string, { not: string; except?: string[] }>; texts: Record<string, Words> }, english?: Record<string, Words>): string[];
export function newKey(line: string, texts: Record<string, Words>, earlier?: Record<string, string>): string;
