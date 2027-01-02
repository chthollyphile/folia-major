import { shuffledCopy } from '../../utils/shuffledCopy';

// 头像游戏按名单下标出题，同名贡献者也各有一次机会。
export const makeContributorOrder = (count: number): number[] =>
    shuffledCopy(Array.from({ length: count }, (_, index) => index));
