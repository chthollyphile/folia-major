import { useRef, type MouseEvent } from 'react';

// Touch browsers can send two single clicks. Count only consecutive presses on the very same copy of an avatar.
export function useAvatarDoublePress() {
    const previous = useRef<{ button: HTMLButtonElement; time: number; touch: boolean } | null>(null);
    return (event: MouseEvent<HTMLButtonElement>) => {
        const last = previous.current;
        const touch = 'pointerType' in event.nativeEvent && event.nativeEvent.pointerType === 'touch';
        const twice = last?.button === event.currentTarget && last.touch === touch
            && (event.detail === 2 || (touch && event.timeStamp - last.time <= 350));
        previous.current = twice || event.detail === 0 ? null : { button: event.currentTarget, time: event.timeStamp, touch };
        return twice;
    };
}
