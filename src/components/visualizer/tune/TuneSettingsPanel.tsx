import React, { useLayoutEffect, useRef } from 'react';
import { Group, Link, PictureGrid, Row, Segmented } from '../../modal/settings/kit';
import type { VisualizerSettingsPanelProps } from '../definition';
import { ToggleRow } from '../panelRows';
import { paintActor } from './actor';
import { REST } from './mood';
import { characters, type Character, type SceneChoice, sceneChoices, type TuneTuning } from './tuning';

// Each tile shows the resting pose cut from the 48 × 48 actor sheet, without a Pixi instance per tile. The crops
// share the tile's 16 : 10 shape: one for the small original, one fitting every persona with its ears and halo.
const CROPS = { original: [12, 24, 24, 15], persona: [4, 14, 40, 25] } as const;
const FONT_URL = 'https://github.com/TakWolf/fusion-pixel-font';
const SCENE_GROUP = { id: 'vis-tune-scene', titleKey: 'options.tuneScene' } as const;
const CHARACTER_GROUP = { id: 'vis-tune-character', titleKey: 'options.tuneCharacter' } as const;

function Portrait({ character }: { character: Character }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [x, y, w, h] = CROPS[character === 'original' ? 'original' : 'persona'];
    useLayoutEffect(() => {
        const ctx = canvas.current?.getContext('2d');
        if (!ctx) return;
        const sheet = document.createElement('canvas');
        sheet.width = 48;
        sheet.height = 48;
        const art = sheet.getContext('2d');
        if (!art) return;
        paintActor(art, { act: 'look', t: 1, time: 0, dir: 0, gait: 0, scene: 1, world: 0, x: 0, y: 0, cam: 0, left: 0, spot: 0, pose: REST, trick: null }, 0.5, character);
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        ctx.drawImage(sheet, x, y, w, h, 0, 0, ctx.canvas.width, ctx.canvas.height);
    }, [character, x, y, w, h]);
    return <canvas ref={canvas} width={160} height={100} className="absolute inset-0 h-full w-full [image-rendering:pixelated]" />;
}

export default function TuneSettingsPanel({ t, tuning, onTuningChange }: VisualizerSettingsPanelProps<TuneTuning>) {
    const picture = React.useCallback((character: Character) => <Portrait character={character} />, []);
    return (
        <>
            <Group def={SCENE_GROUP}>
                <Row label={t('options.tuneScene')} note={t('options.tuneSceneHint')}>
                    <Segmented<SceneChoice>
                        value={tuning.scene}
                        options={sceneChoices.map(value => ({ value, label: t(`options.tuneScene_${value}`) }))}
                        onChange={scene => onTuningChange({ scene })}
                    />
                </Row>
                <ToggleRow
                    label={t('options.tuneKeywordColors')}
                    note={t('options.tuneKeywordColorsHint')}
                    checked={tuning.keywordColors}
                    onChange={keywordColors => onTuningChange({ keywordColors })}
                />
            </Group>
            <Group
                def={CHARACTER_GROUP}
                foot={<>{t('options.tuneFontCredit')} <Link href={FONT_URL}>{t('options.tuneFontCreditLink')}</Link></>}
            >
                <Row
                    below={(
                        <PictureGrid
                            className="-mx-4"
                            value={tuning.character}
                            label={t('options.tuneCharacter')}
                            columns={4}
                            options={characters.map(value => ({ value, label: t(`options.tuneName_${value}`) }))}
                            picture={picture}
                            onChange={character => onTuningChange({ character })}
                        />
                    )}
                />
            </Group>
        </>
    );
}
