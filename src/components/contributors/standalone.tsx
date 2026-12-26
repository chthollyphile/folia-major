import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../i18n/config';
import '../../index.css';
import AppSplashGate from '../AppSplashGate';
import ContributorsPage from './ContributorsPage';

// 独立页不挂载播放器，避免与原标签页争用播放状态。
const closePage = () => {
    if (window.history.length > 1) window.history.back();
    else window.close();
};

const root = document.getElementById('root');
if (root) createRoot(root).render(
    <AppSplashGate>
        <ContributorsPage onClose={closePage} />
    </AppSplashGate>
);
