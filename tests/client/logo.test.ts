import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { LOGO_PATH } from '@/components/common/LogoMark';

const CLIENT = path.resolve(process.cwd(), 'client');
const read = (file: string) => fs.readFileSync(path.join(CLIENT, file), 'utf-8');

describe('the logo', () => {
  it('has a file behind every icon the page links to', () => {
    // The page used to link to a favicon that did not exist.
    const html = read('index.html');
    const icons = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/g)];
    expect(icons).toHaveLength(2);
    for (const [, href] of icons) {
      expect(fs.existsSync(path.join(CLIENT, 'public', href)), href).toBe(true);
    }
  });

  it('is the same drawing in the favicon and in the app', () => {
    expect(read('public/favicon.svg')).toContain(`d="${LOGO_PATH}"`);
  });
});
