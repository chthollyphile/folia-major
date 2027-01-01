import type { Theme } from '../../../types';
import { normalizeAudioLevel } from '../../../utils/audioLevel';
import { mixColors } from '../../../utils/colorMix';

// 米偌的纸面按宣传片的 1600 × 900 坐标绘制，波纹随播放进度移动。
const paperColors = (light: boolean) => light
    ? { center: '#fffbee', edge: '#dbd7c6', wave: '#4946351a' }
    : { center: '#21485a', edge: '#070f20', wave: '#99e5ff32' };

export const miroPalette = (theme: Theme, subtitle: Theme, light: boolean, mix: number) => {
    const paper = paperColors(light);
    const blend = (original: string, target: string) => mix === 0 ? original : mix === 1 ? target : mixColors(original, target, mix);
    return {
        center: blend(paper.center, mixColors(theme.backgroundColor, theme.accentColor, 0.18)),
        edge: blend(paper.edge, theme.backgroundColor),
        wave: mixColors(light ? '#494635' : '#99e5ff', theme.accentColor, mix, (light ? 26 : 50) / 255),
        ink: blend(light ? '#111925' : '#fff9eb', theme.primaryColor),
        caption: blend(light ? '#6a5941' : '#ffda98', subtitle.secondaryColor),
    };
};

export const drawMiroPaper = (ctx: CanvasRenderingContext2D, time: number, power: number, light: boolean, palette = paperColors(light)) => {
    const gradient = ctx.createRadialGradient(800 + 440 * Math.cos(0.4 * time), 380, 10, 800, 450, 1060);
    gradient.addColorStop(0, palette.center);
    gradient.addColorStop(1, palette.edge);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 1600, 900);
    ctx.strokeStyle = palette.wave;
    ctx.lineWidth = 1;
    // 播放器的功率范围是 0–255，满幅对应纸面上的 40 像素。
    const amplitude = 40 * normalizeAudioLevel(power);
    for (let k = 0; k < 36; k++) {
        ctx.beginPath();
        for (let x = -10; x <= 1620; x += 10) {
            const y = 615 + 125 * Math.sin(x / 358 + time * 0.74 + k * 0.032)
                + 50 * Math.sin(x / 197 - time * 0.87 + k * 0.045) + k * 4 + amplitude * Math.cos(x / 200 + time);
            ctx.lineTo(x, y);
        }
        ctx.stroke();
    }
};
