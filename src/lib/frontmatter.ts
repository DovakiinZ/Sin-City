import matter from "gray-matter";
// @ts-expect-error js-yaml 4 ships no type declarations
import { load } from "js-yaml";

/**
 * Parses the front matter of the static /posts/*.md files.
 *
 * gray-matter 4 calls `yaml.safeLoad`, which js-yaml 4 removed (the project
 * pins js-yaml 4 through `overrides`), so a bare `matter(text)` throws
 * "safeLoad is removed in js-yaml 4". Handing gray-matter js-yaml 4's `load`
 * — safe by default — keeps both.
 */
export function parseFrontMatter(text: string): { data: Record<string, unknown>; content: string } {
    const parsed = matter(text, {
        engines: {
            yaml: (source: string) => (load(source) as Record<string, unknown>) || {},
        },
    });
    return { data: parsed.data as Record<string, unknown>, content: parsed.content };
}
