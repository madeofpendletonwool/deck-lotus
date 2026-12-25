// Takes the engine out of a published phase-web image, so building the client needs no Rust and the
// engine matches a released phase-server exactly. wasm-bindgen's JavaScript is in the bundle as its
// own modules; only the address of the .wasm file has to be put back to what the source tree has.
//
//   node reuse-published-wasm.mjs <the image's assets dir> <client/src/wasm> <expected engine sha256>
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [assets, out, engineSha] = process.argv.slice(2);
const files = fs.readdirSync(assets);

for (const name of ['engine', 'draft']) {
  const glue = files.find((f) => f.startsWith(`${name}_wasm-`) && f.endsWith('.js'));
  if (!glue) throw new Error(`No ${name}_wasm-*.js in ${assets}`);
  const source = fs.readFileSync(path.join(assets, glue), 'utf8');
  const [address, remote, local] = source.match(/"(https:\/\/[^"]*_wasm_bg-[^"]+\.wasm)"|new URL\("([^"]*_wasm_bg-[^"]+\.wasm)",import\.meta\.url\)/) || [];
  if (!address) throw new Error(`No .wasm address in ${glue}`);

  let wasm;
  if (local) {
    wasm = fs.readFileSync(path.join(assets, path.basename(local)));
  } else {
    console.log(`Downloading ${remote}`);
    const response = await fetch(remote);
    if (!response.ok) throw new Error(`${remote}: ${response.status}`);
    wasm = Buffer.from(await response.arrayBuffer());
  }
  const sha = crypto.createHash('sha256').update(wasm).digest('hex');
  if (name === 'engine' && sha !== engineSha) throw new Error(`The engine's sha256 is ${sha}, expected ${engineSha}`);
  fs.writeFileSync(path.join(out, `${name}_wasm_bg.wasm`), wasm);
  fs.writeFileSync(path.join(out, `${name}_wasm.js`), source.replace(address, `new URL('${name}_wasm_bg.wasm', import.meta.url)`));
  console.log(`${name}: ${(wasm.length / 1e6).toFixed(1)} MB, sha256 ${sha}`);
}
