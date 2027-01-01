// Read one sibling resource on import. The loaded model needs no song or image data.
const url = new URL('./weights.bin',import.meta.url);
const lengths = [1809119,283804,5038,786464,98308,132208,528832,33052,33052,33052,52480,1312,1312,1312,7680,3072,31488,97792,12960,12960,12960];
const node = url.protocol==='file:' && typeof process!=='undefined' && process.versions?.node;
async function load(){
    if(node){
        const fs = await import('node:fs/promises');
        const data = await fs.readFile(url);
        return (await import('node:zlib')).gunzipSync(data);
    }
    const response = await fetch(url);
    if(!response.ok) throw Error('Unable to read local model weights');
    const source = new Response(response.body.pipeThrough(new DecompressionStream('gzip')));
    return new Uint8Array(await source.arrayBuffer());
}
function encode(part){
    if(node) return part.toString('base64');
    if(typeof part.toBase64==='function') return part.toBase64();
    let text='';
    for(let i=0;i<part.length;i+=8192) text+=String.fromCharCode(...part.subarray(i,i+8192));
    return btoa(text);
}
async function decode(){
    const bytes=await load();
    if(bytes.length!==3978257) throw Error('Incorrect model size');
    let offset=0;
    return lengths.map(n=>{
        const start=offset;
        offset+=n;
        return encode(bytes.subarray(start,offset));
    });
}
export default await decode();
