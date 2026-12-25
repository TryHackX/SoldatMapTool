export function checkLanguage(id?: string): Promise<{ missing: string[]; damaged: string[]; unused: string[]; other: string[] }>;
export function otherWords(language: { fixed?: Record<string, { not: string; except?: string[] }>; texts: Record<string, string | Record<string, string>> }): string[];
