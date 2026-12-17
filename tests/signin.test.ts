import { describe, expect, it } from 'vitest';
import { resetTokenIn, safeNext } from '../src/home/signin';

// Where the home page's sign-in box goes once someone is signed in: only into the app.
describe('signing in on the home page', () => {
  const home = 'https://pondbird.github.io/PondBird-kerf/?signin=1&next=x';

  it('goes on to the app page that sent them, with its template', () => {
    expect(safeNext('app/', home)).toBe('app/');
    expect(safeNext('app/?template=gear-drive', home)).toBe('app/?template=gear-drive');
    expect(safeNext('app/index.html?template=motor-mount#x', 'https://pondbird.github.io/PondBird-kerf/index.html')).toBe('app/index.html?template=motor-mount#x');
    expect(safeNext('app/', 'http://localhost:5173/')).toBe('app/');
  });

  it('never sends them anywhere outside the app', () => {
    for (const bad of ['https://evil.example/app/', '//evil.example/app/', '../app/', '/app/', 'javascript:alert(1)', 'help/', '', null, undefined]) {
      expect(safeNext(bad, home)).toBe('app/');
    }
  });
});

// An emailed link to set a new password opens the home page with #reset=TOKEN.
describe('emailed reset links', () => {
  it('reads the token from the link', () => {
    const t = 'aB3_-'.repeat(8) + 'xyz';
    expect(t).toHaveLength(43);
    expect(resetTokenIn(`#reset=${t}`)).toBe(t);
  });

  it('ignores anything else in the address', () => {
    for (const bad of ['', '#', '#reset=', '#reset=short', '#reset=has spaces in it and is long enough', '#reset=<script>alert(1)</script>xxxxxxxx', '#other=abcdefghijklmnopqrstuvwxyz']) {
      expect(resetTokenIn(bad)).toBeNull();
    }
  });
});
