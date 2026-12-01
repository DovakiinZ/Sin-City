import { parseFrontMatter } from '../src/lib/frontmatter';
import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
it('parses static post front matter', () => {
  const r = parseFrontMatter(readFileSync('public/posts/post1.md', 'utf8'));
  expect(r.data.title).toBe('Hello, ASCII World');
  expect(r.data.tags).toEqual(['intro', 'ascii', 'blog']);
  expect(r.content).toContain('Welcome');
});
