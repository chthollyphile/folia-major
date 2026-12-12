import React from 'react';
import { useTranslation } from 'react-i18next';
import {
    LOCAL_SONG_PLANNED_FIELDS,
    type LocalSongFieldPlan,
    type LocalSongFieldSource,
    type LocalSongPlannedField,
} from '../../../utils/localSongFieldPlan';

// src/components/panelTab/local/LocalSongSourceGrid.tsx
// The local tab's two-by-two list of where the shown title, artists, album and cover come from. What does not come
// from the file (an online fill, a manual choice) is in the strongest text, what is missing in the faintest.

const FIELD_LABEL_KEYS: Record<LocalSongPlannedField, string> = {
    title: 'localMusic.titleLabel',
    artists: 'localMusic.artistLabel',
    album: 'localMusic.albumLabel',
    cover: 'localMusic.coverSource',
};

const SOURCE_TEXT_CLASS: Record<LocalSongFieldSource, string> = {
    manual: 'text-[color:var(--st-t1)]',
    online: 'text-[color:var(--st-t1)]',
    import: 'text-[color:var(--st-t2)]',
    filename: 'text-[color:var(--st-t3)]',
    empty: 'text-[color:var(--st-t3)]',
};

const sourceTextKey = (field: LocalSongPlannedField, source: LocalSongFieldSource): string => {
    switch (source) {
        case 'manual': return 'localMusic.fieldSourceManual';
        case 'online': return 'localMusic.fieldSourceOnline';
        // A cover from the file is its picture or one beside it in the folder, not a tag.
        case 'import': return field === 'cover' ? 'localMusic.fieldSourceFile' : 'localMusic.fieldSourceTags';
        case 'filename': return 'localMusic.fieldSourceFilename';
        case 'empty': return 'localMusic.fieldSourceEmpty';
    }
};

type LocalSongSourceGridProps = {
    sources: LocalSongFieldPlan;
};

export const LocalSongSourceGrid: React.FC<LocalSongSourceGridProps> = ({ sources }) => {
    const { t } = useTranslation();
    return (
        <dl
            aria-label={t('localMusic.fieldSourcesLabel')}
            className="grid grid-cols-2 gap-x-4 gap-y-1 px-1 py-1.5 text-xs leading-[18px]"
        >
            {LOCAL_SONG_PLANNED_FIELDS.map(field => (
                <div key={field} className="flex min-w-0 items-baseline justify-between gap-2">
                    <dt className="shrink-0 text-[color:var(--st-t3)]">{t(FIELD_LABEL_KEYS[field])}</dt>
                    <dd className={`min-w-0 truncate text-right ${SOURCE_TEXT_CLASS[sources[field]]}`}>
                        {t(sourceTextKey(field, sources[field]))}
                    </dd>
                </div>
            ))}
        </dl>
    );
};

export default LocalSongSourceGrid;
