import React, { lazy, Suspense, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { SheetLayerContext } from '../shared/Sheet';

// Electron 不把应用内地址交给外部浏览器。用原生顶层展示整页，保留播放器和设置的原位置。
const ContributorsPage = lazy(() => import('./ContributorsPage'));

export default function ContributorsWindow({ onClose }: { onClose: () => void }) {
    const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
    const { t } = useTranslation();
    useLayoutEffect(() => {
        dialog?.showModal();
        return () => dialog?.close();
    }, [dialog]);

    return createPortal(
        <dialog ref={setDialog} aria-label={t('help.contributors')} data-folia-keyboard-window="true"
            className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-hidden border-0 bg-transparent p-0"
            onKeyDown={event => {
                // Sheets handle Escape and focus trapping on document. Keep all other keys away from the player.
                if ((event.key === 'Escape' || event.key === 'Tab') && dialog?.querySelector('[data-folia-sheet="true"]')) return;
                event.stopPropagation();
            }}
            onCancel={event => {
                event.preventDefault();
                if (!dialog?.querySelector('[data-folia-sheet="true"]')) onClose();
            }}
        >
            <SheetLayerContext.Provider value={dialog}>
                <Suspense fallback={null}>
                    <ContributorsPage onClose={onClose} />
                </Suspense>
            </SheetLayerContext.Provider>
        </dialog>,
        document.body,
    );
}
