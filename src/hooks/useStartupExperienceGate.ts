import { useCallback, useEffect, useState } from 'react';
import { USER_GUIDE_AUTO_OPEN_VERSION } from '../components/modal/userGuideContent';
import { skipsStartupExperience } from '../dev/devLaunchFlags';
import { hasOnboardingLibrarySuiteChoice } from '../library/app/librarySuiteChoice';
import { requestPlaybackEntryViewPrompt, usePlaybackEntryViewStore } from '../stores/usePlaybackEntryViewStore';
import { loadSourcesOnboarding, useSourcesOnboardingStore } from '../components/modal/playback-entry-view/sourcesOnboarding';
import { useSettingsModalStore } from '../stores/useSettingsModalStore';
import { loadLocalFolderAccessCheck, openLocalFolderAccessPrompt, useLocalFolderAccessStore } from '../components/local-folder-access/localFolderAccessCheck';
import { loadQishuiRetiredNotice, openQishuiRetiredPrompt, useQishuiRetiredStore } from '../components/qishui-retired/qishuiRetiredNotice';
import { loadExternalSourcesNotice, openExternalSourcesPrompt, useExternalSourcesNoticeStore } from '../components/external-sources/externalSourcesNotice';

// src/hooks/useStartupExperienceGate.ts

const LAST_SEEN_RELEASE_NOTES_VERSION_STORAGE_KEY = 'folia_last_seen_guide_version';

export type StartupExperienceStep = 'release-notes' | 'playback-entry-view' | 'ponder' | 'local-folder-access' | 'qishui-retired' | 'external-sources' | null;

type StartupExperienceState = {
    isCurrentRelease: boolean;
    /** Ponder onboarding was completed in some version (it is shown once per install). */
    hasSeenPonder: boolean;
    /**
     * Ponder onboarding was completed in this version. It is the last startup step and nothing else opens it,
     * so this means the whole sequence already ran for this release.
     */
    hasFinishedThisRelease: boolean;
    hasSeenReleaseNotes: boolean;
    isReleaseNotesOpen: boolean;
    hasChosenPlaybackEntryView: boolean;
    /**
     * The library-interface page is still owed (both suites exist and it has never been shown). Unlike everything
     * else here it is not gated by the release: everyone is asked once (2026-10-10), whatever version they are on.
     */
    needsLibrarySuitePrompt: boolean;
    /**
     * The sources page is still owed (Folium 2.0 plan §5.3): the main process gave this fresh profile 'pending' and
     * it has not been answered. Like the library-interface page it is not gated by the release.
     */
    needsSourcesPrompt: boolean;
    needsThemeSourcePrompt?: boolean;
    isPlaybackEntryViewPromptOpen: boolean;
    isPonderOnboardingOpen: boolean;
    /**
     * Imported folders can no longer be reached and the one-time page asking for them again is still owed
     * (localFolderAccessCheck.ts). Not gated by the release: it is the last step whenever it is owed.
     */
    needsLocalFolderAccessPrompt: boolean;
    isLocalFolderAccessPromptOpen: boolean;
    /** Whether the folders are still being checked (a page may yet be owed): what comes after it waits. */
    isLocalFolderAccessPending: boolean;
    /**
     * The one-time notice that the built-in Qishui source was removed is owed: a Qishui sign-in is saved on this
     * computer (qishuiRetiredNotice.ts). Not gated by the release: shown after everything else, once.
     */
    needsQishuiRetiredPrompt: boolean;
    isQishuiRetiredPromptOpen: boolean;
    /**
     * The notice for a source Folia no longer ships is owed (externalSourcesNotice.ts): this computer used it and no
     * mod holds it, or the start prompt could not install it. Not gated by the release: shown after everything else.
     */
    needsExternalSourcesPrompt: boolean;
    isExternalSourcesPromptOpen: boolean;
};

/** Chooses the next blocking surface while ensuring that two startup dialogs never overlap. */
export const resolveStartupExperienceStep = ({
    isCurrentRelease,
    hasSeenPonder,
    hasFinishedThisRelease,
    hasSeenReleaseNotes,
    isReleaseNotesOpen,
    hasChosenPlaybackEntryView,
    needsLibrarySuitePrompt,
    needsSourcesPrompt,
    needsThemeSourcePrompt,
    isPlaybackEntryViewPromptOpen,
    isPonderOnboardingOpen,
    needsLocalFolderAccessPrompt,
    isLocalFolderAccessPromptOpen,
    isLocalFolderAccessPending,
    needsQishuiRetiredPrompt,
    isQishuiRetiredPromptOpen,
    needsExternalSourcesPrompt,
    isExternalSourcesPromptOpen,
}: StartupExperienceState): StartupExperienceStep => {
    if (isReleaseNotesOpen || isPlaybackEntryViewPromptOpen || isPonderOnboardingOpen || isLocalFolderAccessPromptOpen
        || isQishuiRetiredPromptOpen || isExternalSourcesPromptOpen) {
        return null;
    }
    // The release sequence (notes, the playback choice, the Ponder gate) only runs on the release that auto-opens
    // it, and not again once finished. Release notes are per version; the playback choice and the Ponder gate are
    // once per install, so having finished Ponder must not suppress a later release's notes.
    const releaseDue = isCurrentRelease && !hasFinishedThisRelease;
    if (releaseDue && !hasSeenReleaseNotes) {
        return 'release-notes';
    }
    // The library-interface page is owed once to every install, the sources page once to a fresh profile, both
    // outside the release gate.
    if ((releaseDue && !hasChosenPlaybackEntryView) || needsLibrarySuitePrompt || needsSourcesPrompt || needsThemeSourcePrompt) {
        return 'playback-entry-view';
    }
    if (releaseDue && !hasSeenPonder) return 'ponder';
    if (needsLocalFolderAccessPrompt) return 'local-folder-access';
    // The two notices wait for the folder check, which may still owe a page.
    if (isLocalFolderAccessPending) return null;
    if (needsQishuiRetiredPrompt) return 'qishui-retired';
    return needsExternalSourcesPrompt ? 'external-sources' : null;
};

const readLastSeenReleaseNotesVersion = (): string | null => (
    typeof window === 'undefined'
        ? null
        : localStorage.getItem(LAST_SEEN_RELEASE_NOTES_VERSION_STORAGE_KEY)
);

/**
 * Runs the first-launch sequence: release notes, the choice prompt (the sources a fresh profile uses, library
 * interface, then playback destination), then the Ponder shortcut gate, then the one-time page asking again for
 * imported folders that can no longer be reached, and last (once that check has answered) the one-time notice that
 * the built-in Qishui source was removed, then the one for a source Folia no longer ships. The prompt is gated by the playback
 * choice alone, so installs that answered the older single-page prompt are not asked again.
 */
export const useStartupExperienceGate = (needsThemeSourcePrompt = false) => {
    const lastSeenPonderVersion = useSettingsModalStore(state => state.lastSeenGuideVersion);
    const isPonderOnboardingOpen = useSettingsModalStore(state => state.isUserGuideModalOpen);
    const setIsPonderOnboardingOpen = useSettingsModalStore(state => state.setIsUserGuideModalOpen);
    const hasChosenPlaybackEntryView = usePlaybackEntryViewStore(state => state.hasChosenPlaybackEntryView);
    const hasSeenLibrarySuitePrompt = usePlaybackEntryViewStore(state => state.hasSeenLibrarySuitePrompt);
    const needsLibrarySuitePrompt = hasOnboardingLibrarySuiteChoice() && !hasSeenLibrarySuitePrompt;
    const isPlaybackEntryViewPromptOpen = usePlaybackEntryViewStore(state => state.isPlaybackEntryViewPromptOpen);
    const sourcesOnboardingStatus = useSourcesOnboardingStore(state => state.status);
    const needsSourcesPrompt = sourcesOnboardingStatus === 'owed';
    const needsLocalFolderAccessPrompt = useLocalFolderAccessStore(state => state.status === 'owed');
    const isLocalFolderAccessPromptOpen = useLocalFolderAccessStore(state => state.isOpen);
    const isLocalFolderAccessPending = useLocalFolderAccessStore(state => state.status === 'unknown');
    const needsQishuiRetiredPrompt = useQishuiRetiredStore(state => state.status === 'owed');
    const isQishuiRetiredPromptOpen = useQishuiRetiredStore(state => state.isOpen);
    const needsExternalSourcesPrompt = useExternalSourcesNoticeStore(state => state.status === 'owed');
    const isExternalSourcesPromptOpen = useExternalSourcesNoticeStore(state => state.isOpen);
    const [lastSeenReleaseNotesVersion, setLastSeenReleaseNotesVersion] = useState(readLastSeenReleaseNotesVersion);
    const [isReleaseNotesOpen, setIsReleaseNotesOpen] = useState(false);
    const appVersion = typeof __APP_VERSION__ === 'undefined' ? null : __APP_VERSION__;

    // Dev shortcut (devLaunchFlags.ts): nothing opens and nothing is marked seen, so turning it off brings the sequence back.
    const nextStep = skipsStartupExperience ? null : resolveStartupExperienceStep({
        isCurrentRelease: Boolean(appVersion && USER_GUIDE_AUTO_OPEN_VERSION === appVersion),
        hasSeenPonder: lastSeenPonderVersion !== null,
        hasFinishedThisRelease: Boolean(appVersion && lastSeenPonderVersion === appVersion),
        hasSeenReleaseNotes: Boolean(appVersion && lastSeenReleaseNotesVersion === appVersion),
        isReleaseNotesOpen,
        hasChosenPlaybackEntryView,
        needsLibrarySuitePrompt,
        needsSourcesPrompt,
        needsThemeSourcePrompt,
        isPlaybackEntryViewPromptOpen,
        isPonderOnboardingOpen,
        needsLocalFolderAccessPrompt,
        isLocalFolderAccessPromptOpen,
        isLocalFolderAccessPending,
        needsQishuiRetiredPrompt,
        isQishuiRetiredPromptOpen,
        needsExternalSourcesPrompt,
        isExternalSourcesPromptOpen,
    });

    // Whether a fresh profile owes the sources page, asked of the main process once (the web build: never). Not
    // asked under the dev shortcut: nothing opens and nothing is recorded, so a fresh profile runs no source until
    // one is switched in "Settings → Sources" (which counts as the answer).
    useEffect(() => {
        if (!skipsStartupExperience) {
            void loadSourcesOnboarding();
            void loadLocalFolderAccessCheck();
            void loadQishuiRetiredNotice();
            void loadExternalSourcesNotice();
        }
    }, []);

    useEffect(() => {
        if (nextStep === 'release-notes') {
            setIsReleaseNotesOpen(true);
        } else if (nextStep === 'playback-entry-view') {
            // The prompt's pages are fixed when it opens: it waits for the main process's word on the sources page.
            if (sourcesOnboardingStatus === 'unknown') return;
            requestPlaybackEntryViewPrompt({
                withSources: sourcesOnboardingStatus === 'owed',
                withThemeSource: needsThemeSourcePrompt,
                withLibrarySuite: hasOnboardingLibrarySuiteChoice(),
            });
        } else if (nextStep === 'ponder') {
            setIsPonderOnboardingOpen(true);
        } else if (nextStep === 'local-folder-access') {
            openLocalFolderAccessPrompt();
        } else if (nextStep === 'qishui-retired') {
            openQishuiRetiredPrompt();
        } else if (nextStep === 'external-sources') {
            openExternalSourcesPrompt();
        }
    }, [nextStep, sourcesOnboardingStatus, needsThemeSourcePrompt, setIsPonderOnboardingOpen]);

    const closeReleaseNotes = useCallback(() => {
        if (appVersion) {
            localStorage.setItem(LAST_SEEN_RELEASE_NOTES_VERSION_STORAGE_KEY, appVersion);
            setLastSeenReleaseNotesVersion(appVersion);
        }
        setIsReleaseNotesOpen(false);
    }, [appVersion]);

    return { isReleaseNotesOpen, closeReleaseNotes };
};
