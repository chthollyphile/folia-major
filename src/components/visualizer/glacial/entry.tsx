import React from 'react';
import { defineVisualizer } from '../definition';

// The glass bends whatever is behind it, so the scene draws its own air and takes no shared background.
const VisualizerGlacial = React.lazy(() => import('./VisualizerGlacial'));

export default defineVisualizer({
    mode: 'glacial',
    order: 125,
    usesWordSegmentation: true,
    labelKey: 'ui.visualizerGlacial',
    labelFallback: 'Glacial',
    previewSeed: 'glacial',
    previewStartOffset: 1.8,
    background: false,
    glyph: (
        <>
            <path d="M12 2v20M3.34 7l17.32 10M3.34 17 20.66 7" />
            <path d="m9 4 3 3 3-3M9 20l3-3 3 3M4 10l3.7-.5L6.5 6M17.5 18l-1.2-3.5L20 14M4 14l3.7.5L6.5 18M17.5 6l-1.2 3.5 3.7.5" />
        </>
    ),
    command: {
        title: 'Visualizer: Glacial',
        description: 'Run through an explosion of ice in stopped time as the lyrics are set in place',
        keywords: ['glacial', 'freeze', 'ice', '3d', '冰凝', '冻结', '冰晶', '穿梭', '时停', '爆炸', 'bullet time'],
    },
    render: props => <VisualizerGlacial {...props} />,
});
