import React from 'react';
import { defineVisualizer } from '../definition';

// 米偌的纸面和波纹跟着歌词时间一起走。
const VisualizerMiro = React.lazy(() => import('./VisualizerMiro'));

export default defineVisualizer({
    mode: 'miro',
    order: 29.25,
    labelKey: 'ui.visualizerMiro',
    labelFallback: 'Miro',
    previewSeed: 'miro',
    previewStartOffset: 0,
    glyph: (
        <>
            <path d="M3 15Q8 11 12 14T21 10M3 18Q8 14 12 17T21 13" />
            <path d="M6 10l1-3 5-5 2 2-5 5z" />
        </>
    ),
    command: {
        title: 'Visualizer: Miro',
        description: 'Handwritten lyrics over flowing lines',
        keywords: ['paper', 'handwriting', '米偌', '手写', '纸张'],
    },
    background: false,
    render: props => <VisualizerMiro {...props} />,
});
