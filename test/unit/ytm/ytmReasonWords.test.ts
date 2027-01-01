import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { ytmLoginFailure } from '../../../sources/ytm/client/ytmLoginFailure';

// test/unit/ytm/ytmReasonWords.test.ts
// YouTube Music's sign-in fails with a reason: a word the desktop side makes (sources/ytm/main/) and
// the window's side reads (ytmLoginFailure.ts). Each side is tested with the word written out, so a
// word renamed on one side only would end as an unknown failure with every test passing. This test
// takes the desktop side's own tables of the words it gives as a reason and asks the window's side
// what each of them is.

const { BROWSER_FAILURES, SIGN_IN_REASONS } = createRequire(import.meta.url)('../../../sources/ytm/main/errors.cjs') as {
    BROWSER_FAILURES: Record<string, unknown>;
    SIGN_IN_REASONS: Record<string, string>;
};

it('every reason the desktop side gives for a failed YouTube Music sign-in is a case the window knows', () => {
    // Its own words, and the browser's ways to fail (a BrowserSignInError's code goes out as the reason).
    const reasons = [...Object.values(SIGN_IN_REASONS), ...Object.keys(BROWSER_FAILURES)];
    expect(reasons).toEqual(expect.arrayContaining(['no-browser', 'folder-in-use', 'not-taken', 'account-missing', 'timeout']));
    for (const reason of reasons) expect(ytmLoginFailure('unavailable', reason)?.case, reason).toBeDefined();
    // A word the window does not know has no case.
    expect(ytmLoginFailure('unavailable', 'renamed-on-one-side')?.case).toBeUndefined();
});
