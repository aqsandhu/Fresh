import fs from 'fs';
import path from 'path';
import { parseArticleBody, safeHref } from '@/lib/articleBody';

describe('the copy of the article text rules', () => {
  it('is the same as the one the website and the app use', () => {
    const shared = fs.readFileSync(path.join(__dirname, '../../../../packages/shared-types/src/articleBody.ts'), 'utf8');
    const copy = fs.readFileSync(path.join(__dirname, '../articleBody.ts'), 'utf8');
    expect(copy.endsWith(shared)).toBe(true);
    expect(copy.slice(0, copy.length - shared.length).split('\n').filter((l) => l && !l.startsWith('//'))).toEqual([]);
  });

  it('works here', () => {
    expect(parseArticleBody('## عنوان\n\nمتن')).toHaveLength(2);
    expect(safeHref('javascript:alert(1)')).toBeNull();
  });
});
