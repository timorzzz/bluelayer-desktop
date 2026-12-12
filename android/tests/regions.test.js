const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assets = path.join(__dirname, '../src/main/assets');
const window = {};
vm.runInNewContext(fs.readFileSync(path.join(assets, 'regions.js'), 'utf8'), {window});
for (const [name, code] of [
  ['DE/德国 01 - AI/Media', 'DE'], ['FR/法国 02', 'FR'], ['英国 01', 'GB'],
  ['🇭🇰 香港 03', 'HK'], ['UK 01', 'GB'], ['新加坡 01', 'SG'],
  ['AI/Media', ''], ['专线 04', ''], ['法國 01', 'FR'], ['Netherlands', 'NL']
]) {
  assert.equal(window.routeRegion.code(name), code, name);
  if (code) assert.ok(fs.existsSync(path.join(assets, 'flags', code.toLowerCase()+'.png')));
}
assert.equal(window.routeRegion.label('🇭🇰 香港 03'), '香港 03');
console.log('Route display cases passed.');
