import { readdirSync } from 'node:fs';
import path from 'node:path';

/** Every Markdown file under `dir`, at any depth, as sorted absolute paths. */
export function markdownFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.md'))
    .map((file) => path.join(dir, file))
    .sort();
}
