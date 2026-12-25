import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';
import { expect, it } from 'vitest';

it('emits every selectable product color in compiled CSS', async () => {
  const path = resolve(process.cwd(), 'src/styles.css');
  const css = await readFile(path, 'utf8');
  const output = await postcss([tailwindcss()]).process(css, { from: path });
  for (const color of ['red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose', 'olive']) {
    expect(output.css).toMatch(new RegExp(`--color-${color}-300\\s*:`));
  }
  const declarations = new Map<string, string[]>();
  output.root.walkRules(rule => {
    if (rule.selector === '.product-tile' || rule.selector === '.product-tile-reordering') {
      declarations.set(rule.selector, rule.nodes.filter(node => node.type === 'decl').map(node => `${node.prop}:${node.value}`));
    }
  });
  expect(declarations.get('.product-tile')).not.toContain('touch-action:none');
  expect(declarations.get('.product-tile-reordering')).toContain('touch-action:none');
});
