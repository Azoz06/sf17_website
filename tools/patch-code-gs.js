// Usage: node tools/patch-code-gs.js path/to/Code.gs   (applies 5 exact-match edits; aborts if any anchor is missing)
const fs = require('fs'), f = process.argv[2] || 'Code.gs'; let s = fs.readFileSync(f, 'utf8');
if (s.includes('legacyDoPost_')) { console.log('Already patched'); process.exit(0); }
const P = [
 ['function doPost(e) {', 'function legacyDoPost_(e) {'],
 ['function registrantKeys_(r) {', 'function registrantKeysLegacy_(r) {'],
 ['return { record: r, files: out };', 'return { record: r, files: out, members: collectMembers_(d) };'],
 ['keys.forEach(function (key) { update[key] = num; });', 'keys.forEach(function (key) { update[key] = num; });\n    Object.assign(update, quotaUpdate_(clean.members, code, num));'],
 ['if (isNew && !record.attachments.length) syncSheets_(number);', 'if (isNew) { try { postRegister_(number); } catch (ex) { console.error(ex); } }\n  if (isNew && !record.attachments.length) syncSheets_(number);']];
for (const [a, b] of P) { if (s.split(a).length !== 2) { console.error('Anchor not found exactly once: ' + a); process.exit(1); } s = s.replace(a, () => b); }
fs.writeFileSync(f, s); console.log('Patched ' + f);
