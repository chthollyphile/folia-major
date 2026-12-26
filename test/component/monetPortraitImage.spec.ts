import { expect, test } from './fixtures';

// test/component/monetPortraitImage.spec.ts
// 切歌瞬间的封面闪烁：画面上必须始终有一张解码好的封面，新的那张只能盖上去，不能先清空再等。

const portraitImages = '[data-monet-portrait-image]';
const networkCover = 'https://covers.probe.invalid/monet.svg';
const coverResponse = {
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="orange"/></svg>',
};

test('decode 拒绝但浏览器成功加载新图时仍切换封面', async ({ mount, page }) => {
    const component = await mount('monetPortraitImage');
    const portrait = component.locator(portraitImages);
    await expect(portrait).toHaveAttribute('src', /7c3aed/);
    await page.evaluate(() => {
        HTMLImageElement.prototype.decode = () => Promise.reject(new DOMException('Decode failed', 'EncodingError'));
    });

    await component.getByRole('button', { name: 'Resolve cached cover' }).click();

    await expect(portrait.last()).toHaveAttribute('src', /10b981/);
    await expect(portrait).toHaveCount(1);
    await expect(portrait).toHaveJSProperty('naturalWidth', 64);
    await expect(portrait).toHaveCSS('opacity', '1');
});

test('首次请求断开后自动重试，恢复时切换到同一地址的封面', async ({ mount, page }) => {
    const component = await mount('monetPortraitImage');
    const portrait = component.locator(portraitImages);
    await expect(portrait).toHaveAttribute('src', /7c3aed/);
    let requests = 0;
    await page.route(networkCover, route => ++requests === 1 ? route.abort('connectionreset') : route.fulfill(coverResponse));

    await component.update({ src: networkCover });

    await expect(portrait.last()).toHaveAttribute('src', networkCover);
    await expect(portrait).toHaveCount(1);
    await expect(portrait).toHaveJSProperty('naturalWidth', 96);
    await expect(portrait).toHaveCSS('opacity', '1');
    expect(requests).toBeGreaterThan(1);
});

test('网络持续失败时延迟重试两次，停止请求后仍显示原封面', async ({ mount, page }) => {
    await page.clock.install();
    const component = await mount('monetPortraitImage');
    const portrait = component.locator(portraitImages);
    await expect(portrait).toHaveCSS('opacity', '1');
    const requests: number[] = [];
    await page.route(networkCover, route => {
        requests.push(performance.now());
        return route.abort('connectionreset');
    });

    await component.update({ src: networkCover });
    await expect.poll(() => requests.length).toBe(3);
    await page.clock.fastForward(30_000);

    await expect(portrait).toHaveAttribute('src', /7c3aed/);
    await expect(portrait).toHaveCSS('opacity', '1');
    expect(requests).toHaveLength(3);
    expect(requests[1] - requests[0]).toBeGreaterThan(100);
    expect(requests[2] - requests[1]).toBeGreaterThan(100);
});

test('快速切歌时晚到的旧图解码结果不能盖住当前封面', async ({ mount, page }) => {
    const component = await mount('monetPortraitImage');
    const portrait = component.locator(portraitImages);
    await expect(portrait).toHaveAttribute('src', /7c3aed/);
    await page.route(networkCover, route => route.fulfill(coverResponse));

    // 浏览器已解码第二张图，只把这一次的 promise 留到第三张图上屏后再兑现。
    const delayed = await page.evaluateHandle(() => {
        const decode = HTMLImageElement.prototype.decode;
        const loaded = new Promise<() => void>(ready => {
            HTMLImageElement.prototype.decode = async function () {
                HTMLImageElement.prototype.decode = decode;
                await decode.call(this);
                await new Promise<void>(resolve => ready(resolve));
            };
        });
        return { loaded };
    });
    await component.getByRole('button', { name: 'Resolve cached cover' }).click();
    const release = await delayed.evaluateHandle(({ loaded }) => loaded);
    await component.update({ src: networkCover });
    await expect(portrait.last()).toHaveAttribute('src', networkCover);
    await release.evaluate(resolve => resolve());

    await expect(portrait).toHaveCount(1);
    await expect(portrait).toHaveAttribute('src', networkCover);
    await expect(portrait).toHaveCSS('opacity', '1');
});

test('暂停过渡时进入莫奈，第一张可用的图不依赖播放继续才能显示', async ({ mount }) => {
    const component = await mount('monetPortraitImage', { blend: 0.75 });
    const portrait = component.locator(portraitImages);
    await expect(portrait).toHaveAttribute('src', /10b981/);
    await expect(portrait).toHaveCSS('opacity', '1', { timeout: 5000 });
});

test('过渡暂停在四分之三时进入莫奈，新封面尚未到也能看见原图', async ({ mount }) => {
    const component = await mount('monetPortraitImage', { blend: 0.75, pending: true });
    const portrait = component.locator(portraitImages);
    await expect(portrait).toHaveAttribute('src', /7c3aed/);
    await expect(portrait).toHaveCSS('opacity', '1', { timeout: 5000 });
    await component.update({ blend: 0.75 });
    await expect(portrait).toHaveCount(2);
    await expect(portrait.first()).toHaveCSS('opacity', '1');
    await expect(portrait.last()).toHaveCSS('opacity', '0');
});

test('连续快切四次时在新图变实之前保留不透明底图', async ({ mount, page }) => {
    await page.clock.install();
    const component = await mount('monetPortraitImage');
    const portrait = component.locator(portraitImages);
    await expect(portrait).toHaveCSS('opacity', '1');
    const original = await portrait.elementHandle();
    await page.clock.pauseAt(new Date(Date.now() + 10_000));
    await page.route(`${networkCover}?*`, route => route.fulfill(coverResponse));
    for (let i = 0; i < 4; i++) {
        const src = `${networkCover}?song=${i}`;
        await component.update({ src });
        await expect(portrait.last()).toHaveAttribute('src', src);
        expect(await original?.evaluate(image => image.isConnected)).toBe(true);
        await expect(portrait.first()).toHaveCSS('opacity', '1');
    }
    await page.clock.runFor(1100);
    await expect(portrait).toHaveCount(1);
    await expect(portrait).toHaveAttribute('src', `${networkCover}?song=3`);
    await expect(portrait).toHaveCSS('opacity', '1');
});

test('连续取消四次交叉淡入时原图始终在场，过期计时器不会回收刚取消的图层', async ({ mount, page }) => {
    await page.clock.install();
    const component = await mount('monetPortraitImage');
    const portrait = component.locator(portraitImages);
    await expect(portrait).toHaveCSS('opacity', '1');
    const original = await portrait.elementHandle();
    await page.clock.pauseAt(new Date(Date.now() + 10_000));
    for (let i = 0; i < 4; i++) {
        const previous = await portrait.last().elementHandle();
        await component.update({ blend: 0 });
        await expect.poll(() => previous?.evaluate(image => !!image.nextElementSibling)).toBe(true);
        await component.update({ blend: 0.6 });
        await page.clock.runFor(32);
        await expect(portrait.last()).toHaveCSS('opacity', '0.6');
        await component.update({});
        await page.clock.runFor(160);
        expect(await original?.evaluate(image => image.isConnected)).toBe(true);
        await expect(portrait.first()).toHaveCSS('opacity', '1');
    }
    const last = await portrait.last().elementHandle();
    await page.clock.runFor(300);
    expect(await last?.evaluate(image => image.isConnected)).toBe(true);
    await page.clock.runFor(700);
    await expect(portrait).toHaveCount(1);
    expect(await original?.evaluate(image => image.isConnected)).toBe(true);
});

test('异步封面 URL 到达时交叉淡入新封面并最终只留下它', async ({ mount }) => {
    const component = await mount('monetPortraitImage');

    const portrait = component.locator(portraitImages);
    const initialNode = await portrait.first().elementHandle();
    await expect.poll(() => portrait.first().evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

    await component.getByRole('button', { name: 'Resolve cached cover' }).click();

    // 交叉淡入期间两张都在，旧的那张仍然完整可见——这一段是「不闪」的定义。
    await expect.poll(() => portrait.count()).toBe(2);
    await expect(portrait.first()).toHaveAttribute('src', /7c3aed/);

    await expect.poll(() => initialNode?.evaluate(image => image.isConnected)).toBe(false);
    await expect(portrait).toHaveCount(1);
    await expect.poll(() => portrait.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
});

test('封面 URL 指向失效 blob 时保留已有封面而不是清空画面', async ({ mount, page }) => {
    const component = await mount('monetPortraitImage');

    const portrait = component.locator(portraitImages);
    const initialNode = await portrait.first().elementHandle();
    await expect.poll(() => portrait.first().evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

    await component.getByRole('button', { name: 'Point at a dead blob' }).click();

    // 解码失败的那张永远上不了台；原来那张既没被换掉也没被淡出。
    await page.waitForTimeout(1500);
    await expect(portrait).toHaveCount(1);
    expect(await initialNode?.evaluate(image => image.isConnected)).toBe(true);
    await expect.poll(() => portrait.evaluate(image => Number(getComputedStyle(image).opacity))).toBe(1);
});
