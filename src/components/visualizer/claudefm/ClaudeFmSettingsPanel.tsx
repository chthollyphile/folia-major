import React, { useLayoutEffect, useRef } from 'react';
import { Group, PictureGrid } from '../../modal/settings/kit';
import type { VisualizerSettingsPanelProps } from '../definition';
import { paintActor } from './actor';
import { characters, type Character, type ClaudeFmTuning } from './tuning';

// Draw the same resting pose as the stage without starting a Pixi instance per tile.
function Portrait({ character }: { character: Character }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    useLayoutEffect(() => {
        const ctx = canvas.current?.getContext('2d');
        if (!ctx) return;
        paintActor(ctx, { act: 'look', t: 1, time: 0, dir: 0, scene: 1, world: 0, x: 0, y: 0, cam: 0 }, 0.5, character);
    }, [character]);
    return <canvas ref={canvas} width={48} height={48} className={`absolute left-1/2 ${character === 'original' ? 'top-[0%] h-[300%]' : 'top-[34%] h-[195%]'} max-w-none -translate-x-1/2 -translate-y-1/2 [image-rendering:pixelated]`} />;
}

export default function ClaudeFmSettingsPanel({ t, tuning, onTuningChange }: VisualizerSettingsPanelProps<ClaudeFmTuning>) {
    const picture = React.useCallback((character: Character) => <Portrait character={character} />, []);
    return (
        <Group def={{ id: 'vis-claudefm-character', titleKey: 'options.claudeFmCharacter' }}>
            <PictureGrid
                value={tuning.character}
                label={t('options.claudeFmCharacter')}
                columns={3}
                options={characters.map(value => ({ value, label: t(`options.claudeFmName_${value}`) }))}
                picture={picture}
                onChange={character => onTuningChange({ character })}
            />
        </Group>
    );
}
