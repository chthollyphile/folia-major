import React, { useState } from 'react';
import FiaEditor from '../../src/components/fiaEditor/FiaEditor';
import { lyricCurrentTime } from '../../src/stores/motionSignals';
import { parseEnhancedLRC } from '../../src/utils/lyrics/parserCore';
import type { ProbeDefinition } from './definition';

// A rapid phrase with a shared boundary for checking hit targets under pointer capture.
const lyrics = parseEnhancedLRC('[00:01.00]<00:01.000>风<00:01.250>吹<00:01.500>过<00:02.000>', '', { includeInterludes: false });

function Probe() {
    const [result, save] = useState('');
    const [open, show] = useState(true);
    return (
        <>
            {open && <FiaEditor active playable isDaylight
                entry={{ songKey: 'local:probe', source: 'local', song: { title: 'FIA' }, lyrics }}
                close={() => show(false)} toggle={() => undefined} seek={time => lyricCurrentTime.set(time)}
                apply={content => { save(content); return Promise.resolve(true); }} />}
            <textarea readOnly value={result} />
        </>
    );
}

export default {
    id: 'fiaEditor',
    title: 'FIA 歌词时间轴',
    description: '逐字拖动、毫秒输入与应用结果。',
    Component: Probe,
} satisfies ProbeDefinition;
