import type { FoliumSourceLoginCase, FoliumSourceLoginFailure, FoliumSourceLoginStep } from '@folia/folium';
import { spotifyCodeOf, spotifyReasonOf } from './spotifyTransport';

// sources/spotify/client/spotifyLoginFailure.ts
// What the sign-in window is handed of a Spotify sign-in that failed. What the desktop side's own words for a
// failure mean is said here only (they are made in sources/spotify/main/).

const CANNOT_LISTEN_PREFIX = 'cannot-listen:';
// System error codes from the loopback listener (EADDRINUSE, EACCES, …): short uppercase tokens only.
const SYSTEM_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,31}$/;

// The desktop side's word for the failure, and the case it is. The four last say why Spotify sent
// no code back, why the code was not exchanged or why the account was not read after the approval:
// Spotify could not be reached, did not answer in time, asked to wait, or refused. 'sign-in-failed'
// is of no case: no code came back, or it was not exchanged, and the desktop side tells no more.
const CASE_OF = new Map<string, FoliumSourceLoginCase>([
    ['cannot-listen', 'cannot-listen'],
    ['account-not-read', 'account-not-read'],
    ['access-denied', 'not-authorized'],
    ['unreachable', 'unreachable'],
    ['no-answer', 'no-answer'],
    ['asked-to-wait', 'retry-later'],
    ['refused', 'refused'],
]);

/** The system error code carried by a `cannot-listen:<code>` reason, or null for any other failure. */
export const spotifyListenErrorCode = (reason: unknown): string | null => {
    if (typeof reason !== 'string' || !reason.startsWith(CANNOT_LISTEN_PREFIX)) return null;
    const code = reason.slice(CANNOT_LISTEN_PREFIX.length);
    return SYSTEM_ERROR_CODE.test(code) ? code : null;
};

/** The locale key for the `cannot-listen` case note, chosen by the loopback listener's system error code. */
export const spotifyListenNoteKey = (listenErrorCode: string | null): 'login.portInUse' | 'login.portDenied' | 'login.port' => {
    if (listenErrorCode === 'EADDRINUSE') return 'login.portInUse';
    if (listenErrorCode === 'EACCES') return 'login.portDenied';
    return 'login.port';
};

// The desktop side's word as a fact. It is the message of an error that `login_check` answers.
export const spotifyLoginFailure = (mainCode: unknown): FoliumSourceLoginFailure | undefined => {
    if (typeof mainCode !== 'string' || !mainCode) return undefined;
    if (mainCode.startsWith(CANNOT_LISTEN_PREFIX)) {
        const code = spotifyListenErrorCode(mainCode);
        return { mainCode: code ? `${CANNOT_LISTEN_PREFIX}${code}` : 'cannot-listen', case: 'cannot-listen' };
    }
    const named = CASE_OF.get(mainCode);
    return { mainCode, ...(named ? { case: named } : {}) };
};

// A step of the sign-in threw: the desktop side's word comes as the error's cause (spotifyTransport.ts).
export const describeSpotifyLoginFailure = (_step: FoliumSourceLoginStep, error: unknown): FoliumSourceLoginFailure | null => (
    (spotifyCodeOf(error) && spotifyLoginFailure(spotifyReasonOf(error))) || null
);
