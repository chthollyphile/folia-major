// test/unit/lyrics/decryption.test.ts

import { describe, expect, it } from 'vitest';
import { krcDecrypt, qrcDecrypt } from '@folia/folium-source-kit';
import { decodeKugouDownloadedLyric } from '../../manual/kugouLyricProvider';

// Helper to compress text using CompressionStream
async function compressDeflate(text: string): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  void writer.write(new TextEncoder().encode(text));
  void writer.close();
  
  const response = new Response(cs.readable);
  const arrayBuffer = await response.arrayBuffer();
  return new Uint8Array(arrayBuffer);
}

describe('decryption helpers', () => {
  it('decrypts KRC XOR format correctly', async () => {
    const originalText = '[00:10.00]Hello Kugou KRC lyrics';
    const compressed = await compressDeflate(originalText);
    
    // Encrypt it with KRC key
    const KRC_KEY = new Uint8Array([
      64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105
    ]);
    
    // Prefix with "krc1" (4 bytes)
    const encrypted = new Uint8Array(4 + compressed.length);
    encrypted[0] = 107; // k
    encrypted[1] = 114; // r
    encrypted[2] = 99;  // c
    encrypted[3] = 49;  // 1
    
    for (let i = 0; i < compressed.length; i++) {
      encrypted[4 + i] = compressed[i] ^ KRC_KEY[i % KRC_KEY.length];
    }
    
    const decrypted = await krcDecrypt(encrypted);
    expect(decrypted).toBe(originalText);
  });

  it('decrypts QRC hex and bytes alike', async () => {
    // A hand-written LRC, deflated and encrypted with the QRC key (its deflate stream fills whole 8-byte blocks, as QQ's do).
    const hex = '4C44FAEC4E31E0B2A7BB00311750F43BBB02CBF57063BB9AF4F9DBF264FA524A2FC65FFF530911B213746791390CAD982757BF951136069CCF95E35B68210A56';
    const text = '[ti:Fixture Song]\n[00:01.00]Hello world\n[00:03.00]Second line\n\n';
    expect(await qrcDecrypt(hex)).toBe(text);
    expect(await qrcDecrypt(` ${hex.toLowerCase()}\n`)).toBe(text);
    expect(await qrcDecrypt(new Uint8Array(hex.match(/../g)!.map(byte => parseInt(byte, 16))))).toBe(text);
  });

  it('refuses QRC with nothing to decrypt', async () => {
    await expect(qrcDecrypt(new Uint8Array())).rejects.toThrow('No data to decrypt');
  });

  it('decodes plain Kugou timed lyrics even when contenttype is not marked as plain text', async () => {
    const lyricText = '[00:10.00]Plain Kugou lyric';
    const decoded = await decodeKugouDownloadedLyric(new TextEncoder().encode(lyricText), 1);

    expect(decoded.lyricText).toBe(lyricText);
    expect(decoded.format).toBe('lrc');
  });
});
