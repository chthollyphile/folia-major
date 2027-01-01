import type { WallLayout } from '../app/lattice/wallLayout';
import { type Bounds, MAX_RENDERED_INSTANCES } from '../wall/layout';

// Reserve the whole corridor for a hint. If it cannot fit the wall budget, jump straight to the destination.
export function contributorFlight(layout: WallLayout, from: Bounds, to: Bounds) {
    const area = {
        left: Math.min(from.left, to.left), top: Math.min(from.top, to.top),
        right: Math.max(from.right, to.right), bottom: Math.max(from.bottom, to.bottom),
    };
    // One world pixel covers device-pixel snapping without spending the tile budget on invisible rows.
    const { posters } = layout.near(area, 1);
    return posters.length < MAX_RENDERED_INSTANCES ? posters : null;
}
