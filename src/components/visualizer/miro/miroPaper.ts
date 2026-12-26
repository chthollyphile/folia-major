// 米偌的纸面按宣传片的 1600 × 900 坐标绘制，波纹随播放进度移动。
export const drawMiroPaper = (ctx: CanvasRenderingContext2D, time: number, power: number, light: boolean, powerMax: 1 | 255 = 255) => {
    const gradient = ctx.createRadialGradient(800 + 440 * Math.cos(0.4 * time), 380, 10, 800, 450, 1060);
    gradient.addColorStop(0, light ? '#fffbee' : '#21485a');
    gradient.addColorStop(1, light ? '#dbd7c6' : '#070f20');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 1600, 900);
    ctx.strokeStyle = light ? '#4946351a' : '#99e5ff32';
    ctx.lineWidth = 1;
    // 播放器的功率范围是 0–255，满幅对应纸面上的 40 像素。
    const amplitude = 40 * Math.min(1, Math.max(0, power / powerMax));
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
