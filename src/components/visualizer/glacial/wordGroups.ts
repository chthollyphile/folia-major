import type { Line } from '../../../types';
import { buildPostLyricLayoutUnits } from '../../../utils/lyrics/cjkSemanticLayout';
import { segmentLyricWords } from '../../../utils/lyrics/wordSegmentation';
import type { FreezeTimeline } from './verseTiming';

// ICU boundaries are UTF-16 offsets. Walk the displayed graphemes once, including spaces and repeated text.
export const wordGroups = (line: Line, timeline: FreezeTimeline) => {
    let offset = 0;
    let cursor = 0;
    const parts = segmentLyricWords(line).map(({ segment, index }) => {
        const first = cursor;
        while (cursor < timeline.length && offset < index + segment.length) {
            offset += timeline[cursor++].char.length;
        }
        const last = timeline.at(cursor - 1);
        return {
            text: segment, first, limit: cursor,
            startTime: timeline.at(first)?.start ?? line.startTime,
            endTime: last ? last.start + last.hold : line.endTime,
        };
    });
    const units = buildPostLyricLayoutUnits({ ...line, words: parts }, { sticky: true });
    let part = 0;
    return units.flatMap(unit => {
        const first = parts[part].first;
        part += unit.words.length;
        const limit = parts[part - 1].limit;
        if (!unit.text.trim() || first >= limit) return [];
        return [{ first, limit, start: unit.startTime, end: unit.endTime }];
    });
};

export type WordGroup = ReturnType<typeof wordGroups>[number];
