import React, { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

// Electron 不把应用内地址交给外部浏览器。用原生顶层展示整页，保留播放器和设置的原位置。
const ContributorsPage = lazy(() => import('./ContributorsPage'));

export default function ContributorsWindow({ onClose }: { onClose: () => void }) {
    const ref = useRef<HTMLDialogElement>(null);
    const { t } = useTranslation();
    useLayoutEffect(() => {
        const dialog = ref.current;
        dialog?.showModal();
        return () => dialog?.close();
    }, []);

    return createPortal(
        <dialog ref={ref} aria-label={t('help.contributors')} data-folia-keyboard-window="true"
            className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-hidden border-0 bg-transparent p-0"
            onKeyDown={event => event.stopPropagation()}
            onCancel={event => {
                event.preventDefault();
                onClose();
            }}
        >
            <Suspense fallback={null}>
                <ContributorsPage onClose={onClose} />
            </Suspense>
        </dialog>,
        document.body,
    );
}
