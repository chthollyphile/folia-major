import React from 'react';
import { AnimatePresence } from 'framer-motion';
import { createRoot } from 'react-dom/client';
import '../../i18n/config';
import '../../index.css';
import AppSplashGate from '../AppSplashGate';
import ContributorsPage from './ContributorsPage';

// 独立页不挂载播放器，避免与原标签页争用播放状态。
const StandaloneContributors = () => {
    const [open, setOpen] = React.useState(true);
    React.useEffect(() => {
        // Back can restore this document from the page cache or move within its history.
        const restore = () => setOpen(true);
        window.addEventListener('pageshow', restore);
        window.addEventListener('popstate', restore);
        return () => {
            window.removeEventListener('pageshow', restore);
            window.removeEventListener('popstate', restore);
        };
    }, []);
    const leave = () => {
        if (window.history.length > 1) {
            window.history.back();
            return;
        }
        window.close();
        // A browser can refuse to close a manually opened tab.
        if (!window.closed) setOpen(true);
    };
    return (
        <AnimatePresence onExitComplete={leave}>
            {open && <ContributorsPage onClose={() => setOpen(false)} />}
        </AnimatePresence>
    );
};

const root = document.getElementById('root');
if (root) createRoot(root).render(
    <AppSplashGate>
        <StandaloneContributors />
    </AppSplashGate>
);
