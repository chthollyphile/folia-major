import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../i18n/config';
import '../../index.css';
import FiaFileTool from './FiaFileTool';
import AppSplashGate from '../AppSplashGate';

// The file tool runs without mounting the library, playback host or online sources.
const root = document.getElementById('root');
if (root) createRoot(root).render(
    <AppSplashGate>
        <FiaFileTool isDaylight={!window.matchMedia('(prefers-color-scheme: dark)').matches} />
    </AppSplashGate>
);
