import React, { useEffect, useMemo } from 'react';
import { FirstFrameContext, type FirstFrameReport } from '@/components/visualizer/styleTransition/firstFrame';

// Mount inside Suspense so a lazy style's placeholder cannot start the capture clock.
export function ExportFrame({ ready, children }: { ready: () => void; children: React.ReactNode }) {
    const report = useMemo(() => {
        let claimed = false;
        const frame: FirstFrameReport = {
            claim: () => { claimed = true; },
            drawn: ready,
        };
        return { frame, mounted: () => { if (!claimed) ready(); } };
    }, [ready]);
    useEffect(() => { report.mounted(); }, [report]);
    return <FirstFrameContext.Provider value={report.frame}>{children}</FirstFrameContext.Provider>;
}
