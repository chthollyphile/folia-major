import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { ArrowRight, MonitorSmartphone, Store } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import type { Theme } from '../../types';
import {
    closeQishuiRetiredPrompt,
    openAwesomeFoliaMods,
    openQishuiReplacementMod,
    useQishuiRetiredStore,
} from './qishuiRetiredNotice';

// src/components/qishui-retired/QishuiRetiredPrompt.tsx
// The one-time notice that the built-in Qishui source was removed (qishuiRetiredNotice.ts says when it shows):
// why, and two ways on, each opening the mods window where it is.

export const QishuiRetiredPrompt: React.FC<{ theme?: Theme | null }> = ({ theme }) => {
    const isOpen = useQishuiRetiredStore(state => state.isOpen);
    return (
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.3 }}
                    className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-4"
                >
                    <PromptPanel theme={theme} />
                </motion.div>
            )}
        </AnimatePresence>
    );
};

const PromptPanel: React.FC<{ theme?: Theme | null }> = ({ theme }) => {
    const { t } = useTranslation();
    const isDaylight = useThemeSettingsStore(state => state.isDaylight);

    const accentColor = theme?.accentColor || (isDaylight ? '#3b82f6' : '#60a5fa');
    const bgClass = isDaylight ? 'bg-white border-zinc-200' : 'bg-[#18181b] border-zinc-800';
    const textPrimary = isDaylight ? 'text-zinc-900' : 'text-zinc-50';
    const textSecondary = isDaylight ? 'text-zinc-500' : 'text-zinc-400';
    const rowClass = isDaylight
        ? 'bg-zinc-50 border-zinc-200 hover:bg-zinc-100'
        : 'bg-white/[0.03] border-zinc-800 hover:bg-white/[0.06]';
    const btnClass = isDaylight
        ? 'bg-gradient-to-r from-zinc-800 to-zinc-900 hover:from-zinc-700 hover:to-zinc-800 text-white shadow-xl shadow-zinc-900/10'
        : 'bg-gradient-to-r from-zinc-100 to-white hover:from-white hover:to-zinc-100 text-zinc-900 shadow-xl shadow-white/10';

    return (
        <motion.div
            initial={{ scale: 0.95, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 10 }}
            transition={{ type: 'spring', bounce: 0, duration: 0.5 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="qishui-retired-title"
            data-testid="qishui-retired-prompt"
            className={`${bgClass} border rounded-[2rem] max-w-lg w-full max-h-[85vh] p-8 shadow-2xl relative overflow-y-auto overflow-x-hidden hide-scrollbar`}
        >
            <div id="qishui-retired-title" className={`text-lg font-semibold ${textPrimary}`}>
                {t('qishuiRetired.title')}
            </div>
            <div className={`mt-2 text-sm leading-relaxed ${textSecondary}`}>
                {t('qishuiRetired.description')}
            </div>

            <div className="mt-5 flex flex-col gap-2">
                <WayOn
                    icon={MonitorSmartphone}
                    title={t('qishuiRetired.smtcTitle')}
                    body={t('qishuiRetired.smtcBody')}
                    action={t('qishuiRetired.smtcAction')}
                    onClick={openQishuiReplacementMod}
                    testId="qishui-retired-smtc"
                    rowClass={rowClass}
                    textPrimary={textPrimary}
                    textSecondary={textSecondary}
                    accentColor={accentColor}
                />
                <WayOn
                    icon={Store}
                    title={t('qishuiRetired.awesomeTitle')}
                    body={t('qishuiRetired.awesomeBody')}
                    action={t('qishuiRetired.awesomeAction')}
                    onClick={openAwesomeFoliaMods}
                    testId="qishui-retired-awesome"
                    rowClass={rowClass}
                    textPrimary={textPrimary}
                    textSecondary={textSecondary}
                    accentColor={accentColor}
                />
            </div>

            <div className={`mt-5 text-[11px] leading-relaxed ${textSecondary}`}>
                {t('qishuiRetired.signedOutHint')}
            </div>

            <div className="mt-5 flex justify-end">
                <button
                    type="button"
                    data-testid="qishui-retired-close"
                    onClick={closeQishuiRetiredPrompt}
                    className={`px-5 py-2.5 rounded-full text-sm font-medium transition-all ${btnClass}`}
                >
                    {t('qishuiRetired.close')}
                </button>
            </div>
        </motion.div>
    );
};

const WayOn: React.FC<{
    icon: LucideIcon;
    title: string;
    body: string;
    action: string;
    onClick: () => void;
    testId: string;
    rowClass: string;
    textPrimary: string;
    textSecondary: string;
    accentColor: string;
}> = ({ icon: Icon, title, body, action, onClick, testId, rowClass, textPrimary, textSecondary, accentColor }) => (
    <button
        type="button"
        data-testid={testId}
        onClick={onClick}
        className={`flex w-full items-start gap-3 rounded-2xl border px-4 py-3 text-left transition-colors ${rowClass}`}
    >
        <Icon className="mt-0.5 h-4 w-4 shrink-0" style={{ color: accentColor }} />
        <span className="min-w-0 flex-1">
            <span className={`block text-sm font-medium ${textPrimary}`}>{title}</span>
            <span className={`mt-0.5 block text-xs leading-relaxed ${textSecondary}`}>{body}</span>
            <span className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium" style={{ color: accentColor }}>
                {action}
                <ArrowRight className="h-3 w-3" />
            </span>
        </span>
    </button>
);
