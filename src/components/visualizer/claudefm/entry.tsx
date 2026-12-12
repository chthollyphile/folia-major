import React from 'react';
import { defineVisualizer } from '../definition';

// One Pixi stage survives track changes so the old scenery can dissolve into the new one.
const ClaudeFm = React.lazy(() => import('./VisualizerClaudeFm'));

export default defineVisualizer({
    mode: 'claudefm',
    order: 125,
    labelKey: 'ui.visualizerClaudeFm',
    labelFallback: 'Claude FM',
    previewSeed: 'claudefm',
    previewStartOffset: 0,
    background: false,
    glyph: <path d="M3 6h18v12H3z M7 10l2 2-2 2 M12 14h4" />,
    command: {
        title: 'Visualizer: Claude FM',
        description: 'Switch to drifting pixel lyrics in animated ASCII scenes',
        keywords: ['claude fm', 'ascii', 'pixel', 'lofi', '像素', '字符画', '电台'],
    },
    render: props => <ClaudeFm {...props} />,
});
